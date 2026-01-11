import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";

const router = Router();

/**
 * POST /api/webhooks/n8n - Closed Loop Feedback from n8n
 * Supports multiple entity types: reconciliation_results, mismatch_case, scan_session
 */
router.post("/n8n", async (req: any, res: any) => {
    try {
        const apiKey = req.headers['x-api-key'];
        // In real prod, compare with process.env.NYX_N8N_API_KEY
        if (process.env.NYX_N8N_API_KEY && apiKey !== process.env.NYX_N8N_API_KEY) {
            return res.status(401).json({ success: false, error: 'Invalid API key' });
        }

        const t = req.headers['x-tenant-id'] || 'demo';
        const {
            entity_type = 'reconciliation_results', // backward compatible default
            entity_id,
            proposal_id,  // legacy field
            status,
            notes,
            updated_by,
            action  // Optional: approve, reject, investigate, escalate
        } = req.body;

        const entityId = entity_id || proposal_id;

        if (!entityId || !status) {
            return res.status(400).json({ success: false, error: "Missing entity_id/proposal_id or status" });
        }

        console.log(`[n8n Webhook] Received: ${entity_type} ${entityId} -> ${status}`);

        let previous_status: string | null = null;
        let tableName: string;
        let idColumn: string;

        // Determine which table to update based on entity_type
        switch (entity_type) {
            case 'mismatch_case':
                tableName = 'mismatch_case';
                idColumn = 'case_id';
                break;
            case 'scan_session':
                tableName = 'scan_sessions';
                idColumn = 'session_id';
                break;
            case 'reconciliation_results':
            default:
                tableName = 'reconciliation_results';
                idColumn = 'result_id';
                break;
        }

        // 1. Fetch current status
        const rows = await q<any>(
            `SELECT status FROM ${tableName} WHERE ${idColumn}=$1 AND tenant_id=$2`,
            [entityId, t]
        );

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                error: `${entity_type} not found`,
                entity_id: entityId
            });
        }

        previous_status = rows[0].status;

        // 2. Update status
        const updateFields: string[] = [`status=$1`];
        const updateParams: any[] = [status.toLowerCase()];
        let paramIdx = 2;

        // Add resolved_at and resolved_by for mismatch_case if resolving
        if (entity_type === 'mismatch_case' && ['resolved', 'rejected', 'approved'].includes(status.toLowerCase())) {
            updateFields.push(`resolved_at=NOW()`);
            updateFields.push(`resolved_by=$${paramIdx++}`);
            updateParams.push(updated_by || 'n8n');

            if (action) {
                updateFields.push(`resolution_type=$${paramIdx++}`);
                updateParams.push(action);
            }
            if (notes) {
                updateFields.push(`resolution_notes=$${paramIdx++}`);
                updateParams.push(notes);
            }
        }

        updateParams.push(entityId, t);

        await q(
            `UPDATE ${tableName} SET ${updateFields.join(', ')} WHERE ${idColumn}=$${paramIdx++} AND tenant_id=$${paramIdx}`,
            updateParams
        );

        // 3. Audit Log (try to insert, ignore if table doesn't exist for proposal_audit_log)
        try {
            await q(
                `INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, details)
                 VALUES ($1, $2, 'n8n_status_update', $3, $4, $5)`,
                [t, updated_by || 'n8n', entity_type, entityId, JSON.stringify({
                    previous_status,
                    new_status: status,
                    action,
                    notes
                })]
            );
        } catch (auditErr) {
            console.warn("[n8n Webhook] Audit log insert failed:", auditErr);
        }

        // 4. Trigger downstream actions (if approved)
        if (status.toLowerCase() === 'approved' && entity_type === 'mismatch_case') {
            console.log(`[n8n Webhook] Mismatch ${entityId} approved. ERP adjustment would be triggered here.`);
            // Future: Call /api/erp/adjust to post adjustment to 1C
        }

        res.json({
            success: true,
            entity_type,
            entity_id: entityId,
            previous_status,
            new_status: status,
            updated_at: new Date().toISOString()
        });

    } catch (e: any) {
        console.error("[n8n Webhook Error]:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/webhooks/status/:entity_type/:entity_id
 * Check current status of an entity (for n8n polling if webhook callback fails)
 */
router.get("/status/:entity_type/:entity_id", async (req: any, res: any) => {
    try {
        const t = req.headers['x-tenant-id'] || 'demo';
        const { entity_type, entity_id } = req.params;

        let tableName: string;
        let idColumn: string;

        switch (entity_type) {
            case 'mismatch_case':
                tableName = 'mismatch_case';
                idColumn = 'case_id';
                break;
            case 'scan_session':
                tableName = 'scan_sessions';
                idColumn = 'session_id';
                break;
            case 'reconciliation_results':
            default:
                tableName = 'reconciliation_results';
                idColumn = 'result_id';
                break;
        }

        const rows = await q<any>(
            `SELECT * FROM ${tableName} WHERE ${idColumn}=$1 AND tenant_id=$2`,
            [entity_id, t]
        );

        if (!rows.length) {
            return res.status(404).json({ success: false, error: "Entity not found" });
        }

        res.json({ success: true, entity_type, entity: rows[0] });
    } catch (e: any) {
        res.status(500).json({ success: false, error: e.message });
    }
});

export default router;
