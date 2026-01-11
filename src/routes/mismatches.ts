import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant, user } from "../auth.js";
import { randomUUID } from "crypto";

const router = Router();

// ========================================
// P1.3: Enhanced Mismatch Detection APIs
// ========================================

/**
 * GET /mismatches
 * List mismatch cases with filters
 */
router.get("/mismatches", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouse_id, status, severity, case_type, limit = "50" } = req.query;

        let sql = `
      SELECT 
        mc.*,
        (SELECT count(*) FROM mismatch_item mi WHERE mi.case_id = mc.case_id) as item_count,
        (SELECT sum(abs(mi.delta)) FROM mismatch_item mi WHERE mi.case_id = mc.case_id) as total_delta
      FROM mismatch_case mc
      WHERE mc.tenant_id = $1
    `;
        const params: any[] = [t];
        let paramIdx = 2;

        if (warehouse_id) {
            sql += ` AND mc.warehouse_id = $${paramIdx++}`;
            params.push(warehouse_id);
        }

        if (status) {
            sql += ` AND mc.status = $${paramIdx++}`;
            params.push(status);
        }

        if (severity) {
            sql += ` AND mc.severity = $${paramIdx++}`;
            params.push(severity);
        }

        if (case_type) {
            sql += ` AND mc.case_type = $${paramIdx++}`;
            params.push(case_type);
        }

        sql += ` ORDER BY mc.created_at DESC LIMIT $${paramIdx}`;
        params.push(parseInt(limit as string));

        const cases = await q(sql, params);

        // Aggregate stats
        const statsResult = await q(`
      SELECT 
        status, 
        count(*)::int as count,
        sum(financial_exposure)::numeric as exposure
      FROM mismatch_case 
      WHERE tenant_id = $1 ${warehouse_id ? 'AND warehouse_id = $2' : ''}
      GROUP BY status
    `, warehouse_id ? [t, warehouse_id] : [t]);

        const stats = {
            total: cases.length,
            by_status: statsResult.reduce((acc: any, r: any) => {
                acc[r.status] = { count: r.count, exposure: r.exposure };
                return acc;
            }, {})
        };

        res.json({ ok: true, result: { cases, stats } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /mismatches/:id
 * Get mismatch case detail with items and evidence
 */
router.get("/mismatches/:id", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        // Get case
        const caseResult = await q(`SELECT * FROM mismatch_case WHERE case_id = $1 AND tenant_id = $2`, [id, t]);
        if (caseResult.length === 0) {
            return res.json({ ok: false, error: "Case not found" });
        }

        const mismatchCase = caseResult[0];

        // Get items
        const items = await q(`
      SELECT * FROM mismatch_item WHERE case_id = $1 ORDER BY abs(delta) DESC
    `, [id]);

        // Get linked evidence
        const evidence = await q(`
      SELECT ea.*, el.link_type, el.created_at as linked_at
      FROM evidence_link el
      JOIN evidence_assets ea ON el.asset_id = ea.asset_id
      WHERE el.entity_type = 'mismatch_case' AND el.entity_id = $1
      ORDER BY ea.captured_at DESC
    `, [id]);

        // Get decision history
        const decisions = await q(`
      SELECT * FROM decision_log 
      WHERE entity_type = 'mismatch_case' AND entity_id = $1
      ORDER BY decided_at DESC
    `, [id]);

        res.json({
            ok: true,
            result: {
                case: mismatchCase,
                items,
                evidence,
                decisions
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /mismatches
 * Create a new mismatch case (typically called by reconciliation engine)
 */
router.post("/mismatches", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const body = req.body;

        const {
            warehouse_id,
            case_type,
            severity,
            detection_source,
            detection_method,
            items // Array of { sku_code, location_key, expected_qty, observed_qty, unit_value? }
        } = body;

        if (!warehouse_id || !items || items.length === 0) {
            return res.json({ ok: false, error: "warehouse_id and items[] required" });
        }

        const caseId = `MC-${Date.now()}-${randomUUID().slice(0, 8)}`;

        // Calculate totals
        let totalExposure = 0;
        const processedItems = items.map((item: any) => {
            const delta = (item.observed_qty || 0) - (item.expected_qty || 0);
            const unitValue = item.unit_value || 0;
            const lineExposure = Math.abs(delta) * unitValue;
            totalExposure += lineExposure;

            return {
                item_id: `MI-${Date.now()}-${randomUUID().slice(0, 8)}`,
                case_id: caseId,
                sku_code: item.sku_code,
                location_key: item.location_key,
                expected_qty: item.expected_qty || 0,
                observed_qty: item.observed_qty || 0,
                delta,
                unit_value: unitValue,
                line_exposure: lineExposure,
                evidence_ids: item.evidence_ids || []
            };
        });

        // Auto-classify based on patterns
        const classification = classifyMismatch(processedItems, case_type);
        const confidenceScore = calculateConfidence(processedItems);
        const autoSeverity = severity || determineSeverity(totalExposure, processedItems);

        // Insert case
        await q(`
      INSERT INTO mismatch_case 
      (case_id, tenant_id, warehouse_id, status, severity, case_type, financial_exposure, 
       confidence_score, classification, detection_source, detection_method)
      VALUES ($1, $2, $3, 'open', $4, $5, $6, $7, $8, $9, $10)
    `, [caseId, t, warehouse_id, autoSeverity, case_type || 'qty_delta', totalExposure,
            confidenceScore, classification, detection_source, detection_method]);

        // Insert items
        for (const item of processedItems) {
            await q(`
        INSERT INTO mismatch_item 
        (item_id, case_id, sku_code, location_key, expected_qty, observed_qty, delta, unit_value, line_exposure, evidence_ids)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [item.item_id, item.case_id, item.sku_code, item.location_key,
            item.expected_qty, item.observed_qty, item.delta, item.unit_value, item.line_exposure,
            JSON.stringify(item.evidence_ids)]);
        }

        res.json({ ok: true, result: { case_id: caseId, item_count: processedItems.length, financial_exposure: totalExposure } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /mismatches/:id/decide
 * Record a decision on a mismatch case
 */
router.post("/mismatches/:id/decide", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const { id } = req.params;
        const body = req.body;

        const { decision, comment } = body;

        if (!decision || !['approve', 'reject', 'recount', 'escalate'].includes(decision)) {
            return res.json({ ok: false, error: "Valid decision required: approve, reject, recount, escalate" });
        }

        // Get current case
        const caseResult = await q(`SELECT * FROM mismatch_case WHERE case_id = $1 AND tenant_id = $2`, [id, t]);
        if (caseResult.length === 0) {
            return res.json({ ok: false, error: "Case not found" });
        }

        const currentCase = caseResult[0];
        const previousStatus = currentCase.status;

        // Determine new status
        const statusMap: Record<string, string> = {
            approve: 'resolved',
            reject: 'rejected',
            recount: 'pending_recount',
            escalate: 'pending_approval'
        };
        const newStatus = statusMap[decision];

        // Update case
        await q(`
      UPDATE mismatch_case 
      SET status = $1, 
          resolved_at = ${decision === 'approve' || decision === 'reject' ? 'NOW()' : 'NULL'},
          resolved_by = ${decision === 'approve' || decision === 'reject' ? '$4' : 'NULL'},
          resolution_type = $2,
          resolution_notes = $3
      WHERE case_id = $5
    `, [newStatus, decision, comment || null, u, id]);

        // Log the decision
        const decisionId = `DEC-${Date.now()}-${randomUUID().slice(0, 8)}`;
        await q(`
      INSERT INTO decision_log 
      (decision_id, tenant_id, entity_type, entity_id, decision, decided_by, comment, auto_decision, previous_status, new_status)
      VALUES ($1, $2, 'mismatch_case', $3, $4, $5, $6, false, $7, $8)
    `, [decisionId, t, id, decision, u, comment || null, previousStatus, newStatus]);

        res.json({ ok: true, result: { case_id: id, decision, new_status: newStatus, decision_id: decisionId } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /mismatches/:id/classify
 * AI classification of a mismatch
 */
router.post("/mismatches/:id/classify", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        // Get case with items
        const caseResult = await q(`SELECT * FROM mismatch_case WHERE case_id = $1 AND tenant_id = $2`, [id, t]);
        if (caseResult.length === 0) {
            return res.json({ ok: false, error: "Case not found" });
        }

        const items = await q(`SELECT * FROM mismatch_item WHERE case_id = $1`, [id]);

        // Run classification
        const classification = classifyMismatch(items, caseResult[0].case_type);
        const confidenceScore = calculateConfidence(items);

        // Update case
        await q(`
      UPDATE mismatch_case SET classification = $1, confidence_score = $2 WHERE case_id = $3
    `, [classification, confidenceScore, id]);

        res.json({
            ok: true,
            result: {
                case_id: id,
                classification,
                confidence_score: confidenceScore,
                explanation: getClassificationExplanation(classification, items)
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;

// ========================================
// Classification & Scoring Logic (P1.3)
// ========================================

function classifyMismatch(items: any[], caseType?: string): string {
    if (!items || items.length === 0) return 'unknown';

    const allNegative = items.every(i => i.delta < 0);
    const allPositive = items.every(i => i.delta > 0);
    const smallDeltas = items.every(i => Math.abs(i.delta) <= 2);
    const singleItem = items.length === 1;

    // Pattern matching for classification
    if (allNegative && smallDeltas) return 'likely_mispick';
    if (allPositive && smallDeltas) return 'count_error';
    if (singleItem && Math.abs(items[0].delta) > 10) return 'theft_risk';
    if (caseType === 'wrong_location') return 'label_issue';
    if (caseType === 'wrong_sku') return 'label_issue';

    // Check for pattern: multiple items with similar small deltas
    if (items.length > 2 && smallDeltas) return 'process_error';

    return 'count_error';
}

function calculateConfidence(items: any[]): number {
    if (!items || items.length === 0) return 0.5;

    let score = 0.7; // Base confidence

    // Boost for consistent patterns
    const allSameSign = items.every(i => i.delta > 0) || items.every(i => i.delta < 0);
    if (allSameSign) score += 0.1;

    // Reduce for large deltas (more suspicious)
    const maxDelta = Math.max(...items.map(i => Math.abs(i.delta)));
    if (maxDelta > 50) score -= 0.2;
    else if (maxDelta > 20) score -= 0.1;

    // Boost for evidence attached
    const hasEvidence = items.some(i => i.evidence_ids && i.evidence_ids.length > 0);
    if (hasEvidence) score += 0.1;

    return Math.max(0, Math.min(1, score));
}

function determineSeverity(exposure: number, items: any[]): string {
    if (exposure >= 10000) return 'critical';
    if (exposure >= 1000) return 'high';
    if (exposure >= 100) return 'medium';
    return 'low';
}

function getClassificationExplanation(classification: string, items: any[]): string {
    const explanations: Record<string, string> = {
        likely_mispick: 'Small negative deltas across items suggest items were picked from wrong locations.',
        count_error: 'Pattern consistent with typical counting errors during physical inventory.',
        theft_risk: 'Large single-item shortage may indicate theft or significant process failure.',
        label_issue: 'Items found in unexpected locations, possibly mislabeled or misplaced.',
        process_error: 'Multiple consistent small errors suggest systematic process issue.',
        unknown: 'Pattern does not match known classification rules.'
    };

    return explanations[classification] || explanations.unknown;
}
