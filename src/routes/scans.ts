import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";
import { evaluateMismatch } from "../ai/scoring.js";

const router = Router();

// List sessions
router.get("/scans", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        const sessions = await q(
            `SELECT session_id, warehouse_id, drone_id, start_at::text as start_at, end_at::text as end_at, status, 
              (SELECT count(*) FROM detections WHERE session_id=scan_sessions.session_id)::int as detections_count
       FROM scan_sessions
       WHERE tenant_id=$1
       ORDER BY start_at DESC
       LIMIT 50`,
            [t]
        );

        res.json({ ok: true, result: sessions });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// Session details
router.get("/scans/:id", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        const session = await q(
            `SELECT session_id, warehouse_id, drone_id, start_at::text as start_at, end_at::text as end_at, status 
       FROM scan_sessions WHERE tenant_id=$1 AND session_id=$2`,
            [t, id]
        );

        if (!session.length) {
            res.json({ ok: false, error: "Session not found" });
            return;
        }

        const detections = await q(
            `SELECT detection_id, sku_code, location_key, observed_qty, confidence 
       FROM detections WHERE tenant_id=$1 AND session_id=$2`,
            [t, id]
        );

        res.json({ ok: true, result: { ...session[0], detections } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// Complete Session & Trigger n8n + RECONCILIATION
router.post("/scans/complete", async (req: any, res: any) => {
    try {
        const { session_id, n8nWebhookUrl, items, drone_id, warehouse_id: reqWarehouse } = req.body;
        const t = tenant(req);
        const warehouseId = reqWarehouse || 'GORI';

        const mismatchesFound: any[] = [];
        let detectionCount = 0;

        // 1. Handle Ad-Hoc Upload (if items provided)
        if (items && Array.isArray(items)) {
            // Create Session Record
            await q(`
                INSERT INTO scan_sessions (session_id, tenant_id, warehouse_id, drone_id, start_at, end_at, status)
                VALUES ($1, $2, $3, $4, NOW(), NOW(), 'COMPLETED')
                ON CONFLICT (session_id) DO UPDATE SET status='COMPLETED', end_at=NOW()
             `, [session_id, t, warehouseId, drone_id || 'Mobile']);

            // Insert Detections & RECONCILE against ERP
            for (const item of items) {
                const observedQty = item.qty || 1;
                const skuCode = item.code;
                const locationKey = item.location || 'Unknown';

                // Insert detection
                await q(`
                    INSERT INTO detections (tenant_id, session_id, sku_code, location_key, observed_qty, confidence, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, NOW())
                 `, [t, session_id, skuCode, locationKey, observedQty, 1.0]);
                detectionCount++;

                // RECONCILIATION: Look up expected qty from ERP snapshot
                const expectedRows = await q(`
                    SELECT isr.expected_qty, s.standard_cost, s.name as sku_name
                    FROM inventory_snapshot_rows isr
                    LEFT JOIN skus s ON isr.sku_code = s.sku_code AND isr.tenant_id = s.tenant_id
                    WHERE isr.tenant_id = $1 AND isr.warehouse_id = $2 AND isr.sku_code = $3
                    ORDER BY isr.snapshot_id DESC LIMIT 1
                `, [t, warehouseId, skuCode]);

                if (expectedRows.length > 0) {
                    const expected = expectedRows[0];
                    const expectedQty = Number(expected.expected_qty || 0);
                    const delta = observedQty - expectedQty;

                    console.log(`[Reconcile] ${skuCode}: Expected=${expectedQty}, Observed=${observedQty}, Delta=${delta}`);

                    // If mismatch found, record it
                    if (delta !== 0) {
                        const unitCost = Number(expected.standard_cost || 0);
                        const financialExposure = Math.abs(delta) * unitCost;

                        // Fetch location reliability (history of failures)
                        const historyRes = await q(`
                            SELECT count(*)::int as failures FROM reconciliation_results 
                            WHERE tenant_id=$1 AND warehouse_id=$2 AND location_key=$3 
                            AND severity in ('high','critical') 
                            AND created_at > NOW() - INTERVAL '7 days'
                        `, [t, warehouseId, locationKey]);
                        const locFailures = historyRes[0]?.failures || 0;
                        const locationReliability = Math.max(0.1, 1 - (locFailures * 0.15));

                        // RUN AI SCORING
                        const scores = evaluateMismatch(expectedQty, observedQty, unitCost, locationReliability, 2);

                        console.log(`[Reconcile] Mismatch detected! Severity: ${scores.severity}, Risk: ${scores.risk.toFixed(2)}`);

                        // Create reconciliation result (for dashboard)
                        const resultId = `REC-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
                        await q(`
                            INSERT INTO reconciliation_results
                            (result_id, tenant_id, warehouse_id, session_id, sku_code, location_key, 
                             expected_qty, observed_qty, delta, severity, confidence_final, status)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open')
                        `, [resultId, t, warehouseId, session_id, skuCode, locationKey,
                            expectedQty, observedQty, delta, scores.severity, scores.confidence]);

                        mismatchesFound.push({
                            result_id: resultId,
                            sku_code: skuCode,
                            sku_name: expected.sku_name,
                            location_key: locationKey,
                            expected_qty: expectedQty,
                            observed_qty: observedQty,
                            delta,
                            severity: scores.severity,
                            confidence: scores.confidence,
                            financial_exposure: financialExposure,
                            risk_factors: scores.factors
                        });
                    }
                } else {
                    console.log(`[Reconcile] ${skuCode}: No ERP record found (new item?)`);
                }
            }
        } else {
            // Standard Update for existing sessions
            await q("UPDATE scan_sessions SET status='COMPLETED', end_at=NOW() WHERE session_id=$1", [session_id]);
        }

        // 2. Trigger n8n Webhook
        const finalWebhook = n8nWebhookUrl || process.env.N8N_WEBHOOK_URL || process.env.VITE_N8N_WEBHOOK_URL;

        if (finalWebhook) {
            console.log(`[Scan] Triggering n8n for Session ${session_id} with ${mismatchesFound.length} mismatches`);
            try {
                // Fetch full session details for the payload
                const session = await q(`SELECT * FROM scan_sessions WHERE session_id=$1`, [session_id]);
                const detections = await q(`SELECT * FROM detections WHERE session_id=$1`, [session_id]);

                // Fire and forget
                fetch(finalWebhook, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        event: 'SCAN_COMPLETED',
                        timestamp: new Date().toISOString(),
                        session: session[0],
                        detections: detections,
                        mismatches: mismatchesFound,
                        summary: {
                            total_scanned: detectionCount,
                            mismatches_found: mismatchesFound.length,
                            total_risk_value: mismatchesFound.reduce((sum, m) => sum + m.financial_exposure, 0)
                        }
                    })
                }).catch(err => console.error("n8n Async Error:", err.message));

            } catch (webhookError) {
                console.error("n8n Webhook Failed:", webhookError);
            }
        }

        res.json({
            ok: true,
            message: "Scan completed and reconciled.",
            session_id,
            detections: detectionCount,
            mismatches: mismatchesFound
        });
    } catch (e: any) {
        console.error("[Scan Complete Error]", e);
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
