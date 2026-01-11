import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";

const router = Router();

router.get("/overview", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        // 1. Active mismatches (by severity)
        const severity = await q(
            `SELECT severity, count(*)::int as c 
       FROM reconciliation_results 
       WHERE tenant_id=$1 AND status='open' 
       GROUP BY severity`,
            [t]
        );

        // 2. Today's Scans
        const todayScans = await q(
            `SELECT count(*)::int as c 
       FROM scan_sessions 
       WHERE tenant_id=$1 AND start_at >= CURRENT_DATE`,
            [t]
        );

        // 3. Pending Approvals
        const pending = await q(
            `SELECT count(*)::int as c 
       FROM adjustment_proposals 
       WHERE tenant_id=$1 AND status='pending_approval'`,
            [t]
        );

        // 4. ERP Sync Status (last posted doc)
        // Check if erp_documents table exists first to avoid error if it's not created
        let lastSync: any[] = [];
        try {
            lastSync = await q(
                `SELECT posted_at::text as posted_at FROM erp_documents 
       WHERE tenant_id=$1 AND status='posted' 
       ORDER BY posted_at DESC LIMIT 1`,
                [t]
            );
        } catch (e) {
            // erp_documents might not exist yet
        }

        // Format for frontend
        const stats = {
            active_mismatches: severity.reduce((acc, row) => acc + row.c, 0),
            critical_mismatches: severity.find(r => r.severity === 'critical')?.c || 0,
            scans_today: todayScans[0]?.c || 0,
            pending_approvals: pending[0]?.c || 0,
            last_erp_sync: lastSync[0]?.posted_at || null
        };

        res.json({ ok: true, result: stats });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
