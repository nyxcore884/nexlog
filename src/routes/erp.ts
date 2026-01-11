import { Router } from "express";
import { z } from "zod";
import { q, withTx } from "../db.js";
import { assertIntranet, tenant, user, role } from "../auth.js";

const router = Router();

/**
 * 1C:Enterprise Integration Layer
 * Handles document creation and posting to ERP
 */

/**
 * Create draft 1C document from approved proposal
 * This is called after approval workflow completes
 */
router.post("/erp/create-document", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        const Body = z.object({
            proposal_id: z.string(),
            doc_type: z.enum(["InventoryAdjustment", "WriteOff", "StockTransfer"]),
            auto_post: z.boolean().default(false)
        });
        const body = Body.parse(req.body ?? {});

        // Get proposal details
        const proposals = await q<any>(
            `SELECT proposal_id, warehouse_id, payload FROM adjustment_proposals
       WHERE tenant_id=$1 AND proposal_id=$2 AND status='approved'`,
            [t, body.proposal_id]
        );

        if (!proposals.length) {
            return res.json({ ok: false, error: "Proposal not found or not approved" });
        }

        const proposal = proposals[0];
        const lines = proposal.payload?.lines || [];

        if (!lines.length) {
            return res.json({ ok: false, error: "No lines in proposal" });
        }

        const docId = `1C_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        await withTx(async (c) => {
            // Create ERP document record
            await c.query(
                `INSERT INTO erp_documents 
         (doc_id, tenant_id, warehouse_id, doc_type, proposal_id, 
          status, created_by, lines, external_id)
         VALUES ($1,$2,$3,$4,$5,'draft',$6,$7::jsonb,NULL)`,
                [
                    docId,
                    t,
                    proposal.warehouse_id,
                    body.doc_type,
                    body.proposal_id,
                    user(req),
                    JSON.stringify(lines)
                ]
            );

            // Audit log
            await c.query(
                `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
         VALUES ($1,$2,$3,'erp_document_created','erp_document',$4,$5)`,
                [t, user(req), role(req), docId, JSON.stringify({ proposal_id: body.proposal_id })]
            );

            // If auto_post enabled, attempt to post to 1C
            if (body.auto_post) {
                try {
                    const posted = await post1CDocument(t, docId, body.doc_type, lines);
                    if (posted.success) {
                        await c.query(
                            `UPDATE erp_documents SET status='posted', external_id=$3, posted_at=now()
               WHERE tenant_id=$1 AND doc_id=$2`,
                            [t, docId, posted.external_id]
                        );
                    }
                } catch (e: any) {
                    console.error("1C posting error:", e);
                    // Document remains in draft - can be retried
                }
            }
        });

        res.json({ ok: true, result: { doc_id: docId, status: body.auto_post ? "posted" : "draft" } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * Post document to 1C via OData/COM API
 */
router.post("/erp/post/:docId", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { docId } = req.params;

        const docs = await q<any>(
            `SELECT doc_id, doc_type, lines FROM erp_documents
       WHERE tenant_id=$1 AND doc_id=$2 AND status='draft'`,
            [t, docId]
        );

        if (!docs.length) {
            return res.json({ ok: false, error: "Document not found or already posted" });
        }

        const doc = docs[0];
        const lines = doc.lines;

        try {
            const posted = await post1CDocument(t, docId, doc.doc_type, lines);

            if (posted.success) {
                await q(
                    `UPDATE erp_documents SET status='posted', external_id=$3, posted_at=now()
           WHERE tenant_id=$1 AND doc_id=$2`,
                    [t, docId, posted.external_id]
                );

                res.json({ ok: true, result: { doc_id: docId, external_id: posted.external_id } });
            } else {
                throw new Error(posted.error);
            }
        } catch (e: any) {
            res.json({ ok: false, error: e.message || "1C posting failed" });
        }
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * List ERP documents
 */
router.get("/erp/documents", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        const docs = await q<any>(
            `SELECT doc_id, warehouse_id, doc_type, status, created_at::text as created_at,
              posted_at::text as posted_at, external_id, 
              jsonb_array_length(lines) as lines_count
       FROM erp_documents
       WHERE tenant_id=$1
       ORDER BY created_at DESC
       LIMIT 100`,
            [t]
        );

        res.json({ ok: true, result: docs });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;

/**
 * Core 1C Posting Logic
 * Replace this with actual 1C OData/COM integration
 */
async function post1CDocument(
    tenantId: string,
    docId: string,
    docType: string,
    lines: any[]
): Promise<{ success: boolean; external_id?: string; error?: string }> {

    // PRODUCTION: Replace with actual 1C API call
    // Example for 1C OData:
    /*
    const response = await fetch(`${process.env.ONEC_ODATA_URL}/Document_InventoryAdjustment`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${Buffer.from(`${process.env.ONEC_USER}:${process.env.ONEC_PASSWORD}`).toString('base64')}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        Date: new Date().toISOString(),
        Warehouse: lines[0]?.warehouse_id,
        Lines: lines.map(l => ({
          SKU: l.sku_code,
          Location: l.location_key,
          QuantityFact: l.qty_fact,
          QuantityAccounting: l.qty_accounting
        }))
      })
    });
  
    if (!response.ok) throw new Error('1C API Error');
    const data = await response.json();
    return { success: true, external_id: data.Ref_Key };
    */

    // DEMO MODE: Simulate successful posting
    if (process.env.NODE_ENV === 'production') {
        // In production, this MUST be replaced with real integration
        // throw new Error("1C integration not configured. Set ONEC_ODATA_URL in environment.");
    }

    // Simulation delay
    await new Promise(resolve => setTimeout(resolve, 500));

    return {
        success: true,
        external_id: `1C_EXT_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
    };
}
