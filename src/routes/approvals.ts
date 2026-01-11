import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";

const router = Router();

/**
 * GET /approvals
 * Pending approval queue
 */
router.get("/approvals", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { limit = "50" } = req.query;

        const proposals = await q(`
      SELECT * FROM adjustment_proposals 
      WHERE tenant_id = $1 AND status = 'pending_approval'
      ORDER BY created_at ASC
      LIMIT $2
    `, [t, parseInt(limit as string)]);

        res.json({ ok: true, result: proposals });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});


/**
 * POST /proposals/create
 * Create an adjustment proposal (called by n8n or auto-correct logic)
 */
router.post("/proposals/create", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const body = req.body;
        const { warehouse_id, doc_type, lines } = body;

        if (!warehouse_id || !lines) {
            return res.json({ ok: false, error: "Missing required fields" });
        }

        const proposalId = `PROP-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;

        await q(`
            INSERT INTO adjustment_proposals 
            (proposal_id, tenant_id, warehouse_id, doc_type, lines, status, created_at)
            VALUES ($1, $2, $3, $4, $5, 'pending_approval', NOW())
        `, [proposalId, t, warehouse_id, doc_type || 'Inventory Adjustment', JSON.stringify(lines)]);

        res.json({ ok: true, result: { proposal_id: proposalId } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
