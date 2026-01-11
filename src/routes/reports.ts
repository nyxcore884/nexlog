import { Router } from "express";
import { assertIntranet, tenant } from "../auth.js";
import { q } from "../db.js";

const router = Router();

// POST /api/reports/generate - Generate Audit PDF
router.post("/generate", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { report_type, date_range, format = 'pdf' } = req.body;

        // Mock PDF Generation
        // In real app: use `pdfkit` or `puppeteer`
        console.log(`Generating ${report_type} report for ${t}...`);

        const reportId = `RPT-${Date.now()}`;
        const url = `https://nyx-storage.s3.amazonaws.com/reports/${reportId}.pdf`;

        // Log generation
        await q(
            `INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, details)
             VALUES ($1, $2, 'generate_report', 'report', $3, $4)`,
            [t, 'system', reportId, JSON.stringify({ type: report_type, url })]
        );

        return res.json({
            ok: true,
            result: {
                report_id: reportId,
                status: "ready",
                download_url: url, // Mock URL
                generated_at: new Date().toISOString()
            }
        });

    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
