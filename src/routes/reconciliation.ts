
import { Router } from "express";
import { z } from "zod";
import { q, withTx } from "../db.js";
import { assertIntranet, tenant, user, role } from "../auth.js";
import { randomUUID } from "crypto";

const router = Router();

// ========================================
// Reconciliation Engine
// ========================================

/**
 * Core Reconciliation Engine
 * Compares detections against ERP snapshot and generates mismatches
 * POST /reconcile/session/:sessionId
 */
router.post("/reconcile/session/:sessionId", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { sessionId } = req.params;

        // Get session warehouse
        const sessions = await q<any>(
            `SELECT warehouse_id FROM scan_sessions WHERE tenant_id=$1 AND session_id=$2`,
            [t, sessionId]
        );
        if (!sessions.length) {
            return res.json({ ok: false, error: "Session not found" });
        }
        const warehouseId = sessions[0].warehouse_id;

        // Get latest snapshot for this warehouse
        const snapshots = await q<any>(
            `SELECT snapshot_id FROM inventory_snapshots 
       WHERE tenant_id=$1 AND warehouse_id=$2 
       ORDER BY taken_at DESC LIMIT 1`,
            [t, warehouseId]
        );
        if (!snapshots.length) {
            return res.json({ ok: false, error: "No ERP snapshot found" });
        }
        const snapshotId = snapshots[0].snapshot_id;

        // Get all detections for this session
        const detections = await q<any>(
            `SELECT detection_id, sku_code, location_key, observed_qty, confidence, meta
       FROM detections 
       WHERE tenant_id=$1 AND session_id=$2`,
            [t, sessionId]
        );

        let reconciled = 0;
        let mismatches = 0;

        await withTx(async (c) => {
            for (const det of detections) {
                // Get expected quantity from snapshot
                const expected = await c.query(
                    `SELECT expected_qty FROM inventory_snapshot_rows
           WHERE snapshot_id=$1 AND tenant_id=$2 AND sku_code=$3 AND location_key=$4`,
                    [snapshotId, t, det.sku_code, det.location_key]
                );

                const expectedQty = expected.rows.length ? Number(expected.rows[0].expected_qty) : 0;
                const observedQty = Number(det.observed_qty);
                const delta = observedQty - expectedQty;
                const absDelta = Math.abs(delta);

                // Severity classification
                let severity: string;
                if (absDelta >= 20) severity = "critical";
                else if (absDelta >= 10) severity = "high";
                else if (absDelta >= 5) severity = "medium";
                else severity = "low";

                // Only create mismatch if there's a discrepancy
                if (delta !== 0) {
                    const resultId = `recon_${Date.now()}_${randomUUID().slice(0, 8)}`;

                    // NEW: AI Risk Assessment
                    let riskScore = 0;
                    let recommendation = 'MANUAL_REVIEW';

                    try {
                        const { llmService } = await import("../services/llmService.js");
                        const assessment = await llmService.assessRisk({
                            sessionId,
                            caseId: resultId,
                            skuCode: det.sku_code,
                            locationKey: det.location_key,
                            expectedQty,
                            measuredQty: observedQty,
                            deltaQty: delta,
                            stdCost: 10, // Placeholder cost
                            exposureUsd: Math.abs(delta) * 10,
                            confidence: det.confidence
                        });
                        riskScore = assessment.riskScore;
                        recommendation = assessment.recommendation;
                    } catch (e) {
                        console.error("AI Risk Assessment Failed:", e);
                    }

                    await c.query(
                        `INSERT INTO reconciliation_results 
             (result_id, tenant_id, warehouse_id, session_id, sku_code, location_key,
              expected_qty, observed_qty, delta, severity, confidence_final, status, evidence_asset_ids,
              risk_score, ai_recommendation)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12, $13, $14)`,
                        [
                            resultId, t, warehouseId, sessionId, det.sku_code, det.location_key,
                            expectedQty, observedQty, delta, severity, det.confidence,
                            JSON.stringify(det.meta?.asset_id ? [det.meta.asset_id] : []),
                            riskScore, recommendation
                        ]
                    );
                    mismatches++;
                }
                reconciled++;
            }

            // Log reconciliation completion
            const auditHash = await (await import("../services/auditVerification.js")).default.createAuditEntry(
                t, user(req), role(req), 'reconciliation_complete', 'session', sessionId, { reconciled, mismatches }
            );
        });

        res.json({ ok: true, result: { reconciled, mismatches, session_id: sessionId } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * Get reconciliation results for a warehouse
 * GET /reconcile/warehouse/:warehouseId
 */
router.get("/reconcile/warehouse/:warehouseId", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouseId } = req.params;

        const results = await q<any>(
            `SELECT result_id, sku_code, location_key, expected_qty, observed_qty, 
              delta, severity, confidence_final, status, created_at::text as created_at,
              evidence_asset_ids
       FROM reconciliation_results
       WHERE tenant_id=$1 AND warehouse_id=$2 AND status='open'
       ORDER BY ABS(delta) DESC, created_at DESC
       LIMIT 100`,
            [t, warehouseId]
        );

        res.json({ ok: true, result: { mismatches: results } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * Mark mismatch as resolved
 * POST /reconcile/:resultId/resolve
 */
router.post("/reconcile/:resultId/resolve", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { resultId } = req.params;

        const Body = z.object({
            resolution: z.enum(["accepted", "rejected", "corrected"]),
            notes: z.string().optional()
        });
        const body = Body.parse(req.body ?? {});

        await withTx(async (c) => {
            await c.query(
                `UPDATE reconciliation_results SET status=$3, resolved_at=now(), resolved_by=$4
         WHERE tenant_id=$1 AND result_id=$2`,
                [t, resultId, body.resolution, user(req)]
            );

            await c.query(
                `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
         VALUES ($1,$2,$3,'mismatch_resolved','reconciliation',$4,$5)`,
                [t, user(req), role(req), resultId, JSON.stringify(body)]
            );
        });

        res.json({ ok: true, result: { result_id: resultId, status: body.resolution } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
