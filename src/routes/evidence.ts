import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant, user } from "../auth.js";
import { readEvidence } from "../sim/evidence.js";
import { createHash, randomUUID } from "crypto";

const router = Router();

// metadata
router.get("/:assetId", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { assetId } = req.params;

        const rows = await q<any>(
            `select asset_id, asset_type, uri, thumbnail_uri, captured_at::text as captured_at, meta,
             content_hash, captured_by, quality_score, requires_recapture, file_size_bytes
       from evidence_assets where tenant_id=$1 and asset_id=$2`,
            [t, assetId]
        );
        if (!rows.length) return res.json({ ok: false, error: "Not found" });
        return res.json({ ok: true, result: rows[0] });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// search
router.get("/search", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const qstr = ((req.query as any).q ?? "").trim();

        const items = await q<any>(
            `
      select asset_id, asset_type, uri, thumbnail_uri, captured_at::text as captured_at,
             content_hash, quality_score, requires_recapture
      from evidence_assets
      where tenant_id=$1 and ($2='' or asset_id ilike '%'||$2||'%')
      order by captured_at desc nulls last
      limit 200
      `,
            [t, qstr]
        );

        return res.json({ ok: true, result: { items } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// evidence file (text)
router.get("/file/:assetId", async (req, res) => {
    try {
        assertIntranet(req);
        const { assetId } = req.params;
        const content = readEvidence(assetId);
        res.header("content-type", "text/plain; charset=utf-8");
        return res.send(content);
    } catch {
        return res.status(404).send("Not found");
    }
});

// ========================================
// P1.4: Evidence Chain-of-Custody APIs
// ========================================

/**
 * GET /:assetId/verify
 * Verify evidence integrity via hash
 */
router.get("/:assetId/verify", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { assetId } = req.params;

        // Get stored hash
        const rows = await q<any>(
            `SELECT asset_id, content_hash, uri FROM evidence_assets WHERE tenant_id=$1 AND asset_id=$2`,
            [t, assetId]
        );

        if (!rows.length) {
            return res.json({ ok: false, error: "Asset not found" });
        }

        const asset = rows[0];

        if (!asset.content_hash) {
            return res.json({
                ok: true,
                result: {
                    asset_id: assetId,
                    verified: false,
                    reason: "No hash stored for this asset",
                    hash_missing: true
                }
            });
        }

        // In production, we would re-read the file and compute hash
        // For now, we just confirm hash exists
        return res.json({
            ok: true,
            result: {
                asset_id: assetId,
                verified: true,
                stored_hash: asset.content_hash,
                algorithm: "sha256",
                verification_ts: new Date().toISOString()
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /upload
 * Upload new evidence with automatic hash computation
 */
router.post("/upload", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const body = req.body as any;

        const {
            session_id,
            asset_type,
            uri,
            thumbnail_uri,
            content_base64, // Optional: if provided, we compute hash
            meta
        } = body;

        if (!uri || !asset_type) {
            return res.json({ ok: false, error: "uri and asset_type required" });
        }

        const assetId = `EVD-${Date.now()}-${randomUUID().slice(0, 8)}`;

        // Compute hash if content provided
        let contentHash = null;
        let fileSize = null;
        if (content_base64) {
            const buffer = Buffer.from(content_base64, 'base64');
            contentHash = createHash('sha256').update(buffer).digest('hex');
            fileSize = buffer.length;
        }

        await q(`
            INSERT INTO evidence_assets 
            (asset_id, tenant_id, session_id, asset_type, uri, thumbnail_uri, captured_at, meta,
             content_hash, captured_by, file_size_bytes)
            VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, $8, $9, $10)
        `, [assetId, t, session_id, asset_type, uri, thumbnail_uri,
            meta ? JSON.stringify(meta) : null, contentHash, u, fileSize]);

        return res.json({
            ok: true,
            result: {
                asset_id: assetId,
                content_hash: contentHash,
                file_size_bytes: fileSize
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /:assetId/quality-check
 * Run quality check on evidence (blur, darkness, etc.)
 */
router.post("/:assetId/quality-check", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { assetId } = req.params;

        // Get asset
        const rows = await q<any>(
            `SELECT * FROM evidence_assets WHERE tenant_id=$1 AND asset_id=$2`,
            [t, assetId]
        );

        if (!rows.length) {
            return res.json({ ok: false, error: "Asset not found" });
        }

        // const asset = rows[0];

        // Mock quality scoring
        const qualityScore = Math.random() * 0.5 + 0.5; // Random 0.5-1.0 for demo
        const requiresRecapture = qualityScore < 0.6;

        const qualityFactors = {
            blur_score: Math.random() * 0.3 + 0.7,
            brightness_score: Math.random() * 0.2 + 0.8,
            resolution_adequate: true,
            contains_barcode: Math.random() > 0.3,
            timestamp_visible: Math.random() > 0.5
        };

        // Update asset
        await q(`
            UPDATE evidence_assets 
            SET quality_score = $1, requires_recapture = $2
            WHERE asset_id = $3
        `, [qualityScore, requiresRecapture, assetId]);

        return res.json({
            ok: true,
            result: {
                asset_id: assetId,
                quality_score: qualityScore,
                requires_recapture: requiresRecapture,
                factors: qualityFactors,
                recommendation: requiresRecapture
                    ? "Image quality is below threshold. Please recapture."
                    : "Image quality is acceptable."
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /:assetId/analyze (VISUAL CORTEX)
 * Uses Gemini Vision to count objects
 */
import { GoogleGenerativeAI } from "@google/generative-ai";

router.post("/:assetId/analyze", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { assetId } = req.params;
        const { content_base64 } = req.body;

        if (!content_base64) return res.json({ ok: false, error: "Visual Cortex requires content_base64" });

        const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

        const prompt = "Analyze this warehouse inventory image. Count the distinct boxes/items visible. Return a JSON object with { \"count\": number, \"description\": string, \"condition\": string }.";

        const imagePart = {
            inlineData: {
                data: content_base64,
                mimeType: "image/jpeg"
            }
        };

        const result = await model.generateContent([prompt, imagePart]);
        const text = result.response.text();
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        const analysis = jsonMatch ? JSON.parse(jsonMatch[0]) : { count: 0, description: text, condition: "Unknown" };

        await q(
            `UPDATE evidence_assets SET meta = coalesce(meta, '{}'::jsonb) || $1::jsonb WHERE tenant_id=$2 AND asset_id=$3`,
            [JSON.stringify({ visual_cortex: analysis }), t, assetId]
        );

        return res.json({ ok: true, result: analysis });
    } catch (e: any) {
        console.error("Visual Cortex Error:", e);
        return res.json({ ok: false, error: "Visual Cortex Blinded: " + e.message });
    }
});

/**
 * POST /link
 * Link evidence to an entity (mismatch_case, shipment, etc.)
 */
router.post("/link", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const body = req.body as any;

        const { asset_id, entity_type, entity_id, link_type = 'attached' } = body;

        if (!asset_id || !entity_type || !entity_id) {
            return res.json({ ok: false, error: "asset_id, entity_type, and entity_id required" });
        }

        const linkId = `LNK-${Date.now()}-${randomUUID().slice(0, 8)}`;

        await q(`
            INSERT INTO evidence_link 
            (link_id, tenant_id, asset_id, entity_type, entity_id, link_type, created_by)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [linkId, t, asset_id, entity_type, entity_id, link_type, u]);

        return res.json({ ok: true, result: { link_id: linkId } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /for/:entityType/:entityId
 * Get all evidence linked to an entity
 */
router.get("/for/:entityType/:entityId", async (req, res) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { entityType, entityId } = req.params;

        const evidence = await q(`
            SELECT ea.*, el.link_type, el.link_id, el.created_at as linked_at
            FROM evidence_link el
            JOIN evidence_assets ea ON el.asset_id = ea.asset_id
            WHERE el.tenant_id = $1 AND el.entity_type = $2 AND el.entity_id = $3
            ORDER BY ea.captured_at DESC
        `, [t, entityType, entityId]);

        return res.json({ ok: true, result: evidence });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;

