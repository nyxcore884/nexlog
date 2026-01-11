import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";

const router = Router();

import { auditVerificationService } from "../services/auditVerification.js";
import { pdfGenerator } from "../services/pdfGenerator.js";

router.get("/audit", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        const logs = await q(
            `SELECT log_id, actor, action, entity_type, entity_id, details::text as details, 
                    payload_hash, created_at::text as created_at
       FROM audit_log
       WHERE tenant_id=$1
       ORDER BY created_at DESC
       LIMIT 100`,
            [t]
        );

        res.json({ ok: true, result: logs });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.get("/audit/verify", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const result = await auditVerificationService.verifyAuditLog(t);
        res.json({ ok: true, result });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.get("/audit/compliance-report", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        // 1. Get compliance data
        const complianceData = await auditVerificationService.generateComplianceReport(t);

        // 2. Fetch raw audit entries for the PDF
        const logs = await q(
            `SELECT * FROM audit_log WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 500`,
            [t]
        );

        // 3. Generate PDF
        const pdfResult = await pdfGenerator.generateAuditReport({
            caseId: `COMPLIANCE-${Date.now()}`,
            tenantId: t,
            entries: logs.map((row: any) => ({
                id: row.id,
                timestamp: new Date(row.created_at),
                actor: row.actor,
                action: row.action,
                entityType: row.entity_type,
                entityId: row.entity_id,
                details: row.details,
                payloadHash: row.payload_hash
            })),
            summary: {
                totalExposure: 0, // Placeholder
                mismatchCount: 0,
                resolvedCount: 0,
                pendingCount: 0
            },
            generatedAt: new Date(),
            generatedBy: req.user?.email || "system"
        });

        res.json({
            ok: true,
            compliance: complianceData,
            report: {
                fileName: pdfResult.fileName,
                sha256Hash: pdfResult.sha256Hash
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
