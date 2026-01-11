import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";
import {
    calculatePositionConfidence,
    getConfidenceDecaySQL,
    generateRecommendation,
    MISMATCH_PATTERNS,
    AUTO_APPROVAL_RULES,
    evaluateRules
} from "../ai/intelligence.js";

const router = Router();

// ========================================
// AI Intelligence APIs
// ========================================

/**
 * GET /api/ai/patterns
 * List available mismatch patterns
 */
router.get("/patterns", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        res.json({
            ok: true,
            result: MISMATCH_PATTERNS.map(p => ({
                pattern_id: p.pattern_id,
                name: p.name,
                description: p.description,
                classification: p.classification,
                recommended_action: p.recommended_action
            }))
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /api/ai/rules
 * List auto-approval rules
 */
router.get("/rules", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        res.json({
            ok: true,
            result: AUTO_APPROVAL_RULES.map(r => ({
                rule_id: r.rule_id,
                name: r.name,
                description: r.description,
                priority: r.priority,
                action: r.action,
                enabled: r.enabled
            }))
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /api/ai/recommend/:caseId
 * Generate AI recommendation for a mismatch case
 */
router.post("/recommend/:caseId", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { caseId } = req.params;

        // Get case
        const cases = await q(`SELECT * FROM mismatch_case WHERE case_id = $1 AND tenant_id = $2`, [caseId, t]);
        if (!cases.length) {
            return res.json({ ok: false, error: "Case not found" });
        }
        const mismatchCase = cases[0];

        // Get items
        const items = await q(`SELECT * FROM mismatch_item WHERE case_id = $1`, [caseId]);

        // Generate AI analysis

        const recommendation = await generateRecommendation(
            `CASE-${Date.now()}`,
            items,
            mismatchCase.financial_exposure || 0, // Use mismatchCase.financial_exposure
            'manual_scan' // Use 'manual_scan' as detection method
        );
        // Update case with AI classification and confidence
        await q(`
      UPDATE mismatch_case 
      SET classification = $1, confidence_score = $2
      WHERE case_id = $3
    `, [recommendation.classification, recommendation.confidence, caseId]);

        res.json({ ok: true, result: recommendation });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /api/ai/auto-process/:caseId
 * Automatically process a case based on rules (if eligible)
 */
router.post("/auto-process/:caseId", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { caseId } = req.params;

        // Get case
        const cases = await q(`SELECT * FROM mismatch_case WHERE case_id = $1 AND tenant_id = $2`, [caseId, t]);
        if (!cases.length) {
            return res.json({ ok: false, error: "Case not found" });
        }
        const mismatchCase = cases[0];

        // Only process open cases
        if (mismatchCase.status !== 'open') {
            return res.json({ ok: false, error: "Case is not in open status", current_status: mismatchCase.status });
        }

        // Get items
        const items = await q(`SELECT * FROM mismatch_item WHERE case_id = $1`, [caseId]);
        const maxAbsDelta = items.length > 0 ? Math.max(...items.map((i: any) => Math.abs(i.delta))) : 0;

        // Evaluate rules
        const ruleResult = evaluateRules({
            financial_exposure: mismatchCase.financial_exposure || 0,
            confidence_score: mismatchCase.confidence_score || 0.5,
            severity: mismatchCase.severity || 'medium',
            classification: mismatchCase.classification || 'unknown',
            max_abs_delta: maxAbsDelta
        });

        if (!ruleResult.auto_decision) {
            return res.json({
                ok: true,
                result: {
                    processed: false,
                    reason: ruleResult.reason,
                    action: ruleResult.action,
                    requires_manual: true
                }
            });
        }

        // Apply auto-decision
        const newStatus = ruleResult.action === 'auto_approve' ? 'resolved' : 'rejected';
        const resolutionType = ruleResult.action;

        await q(`
      UPDATE mismatch_case 
      SET status = $1, 
          resolved_at = NOW(), 
          resolved_by = 'SYSTEM',
          resolution_type = $2,
          resolution_notes = $3
      WHERE case_id = $4
    `, [newStatus, resolutionType, ruleResult.reason, caseId]);

        // Log the decision
        const decisionId = `DEC-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        await q(`
      INSERT INTO decision_log 
      (decision_id, tenant_id, entity_type, entity_id, decision, decided_by, comment, auto_decision, rule_applied, previous_status, new_status)
      VALUES ($1, $2, 'mismatch_case', $3, $4, 'SYSTEM', $5, true, $6, $7, $8)
    `, [decisionId, t, caseId, ruleResult.action, ruleResult.reason, ruleResult.rule?.rule_id || null, 'open', newStatus]);

        res.json({
            ok: true,
            result: {
                processed: true,
                action: ruleResult.action,
                new_status: newStatus,
                rule_applied: ruleResult.rule?.rule_id,
                reason: ruleResult.reason,
                decision_id: decisionId
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /api/ai/decay-confidence
 * Run confidence decay on all inventory positions
 */
router.post("/decay-confidence", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouse_id } = req.body;

        let sql = getConfidenceDecaySQL();
        if (warehouse_id) {
            sql = sql.replace('WHERE', `WHERE warehouse_id = '${warehouse_id}' AND`);
        }

        const result = await q(sql);

        res.json({
            ok: true,
            result: {
                message: "Confidence decay applied",
                timestamp: new Date().toISOString()
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /api/ai/position-confidence
 * Get detailed confidence breakdown for a position
 */
router.get("/position-confidence", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouse_id, sku_code, location_key } = req.query;

        if (!warehouse_id || !sku_code || !location_key) {
            return res.json({ ok: false, error: "warehouse_id, sku_code, and location_key required" });
        }

        // Get position
        const positions = await q(`
      SELECT * FROM inventory_onhand 
      WHERE tenant_id = $1 AND warehouse_id = $2 AND sku_code = $3 AND location_key = $4
    `, [t, warehouse_id, sku_code, location_key]);

        if (!positions.length) {
            return res.json({ ok: false, error: "Position not found" });
        }

        const position = positions[0];

        // Get evidence count
        const evidenceResult = await q(`
      SELECT count(*) as cnt, avg(quality_score) as avg_quality
      FROM evidence_link el
      JOIN evidence_assets ea ON el.asset_id = ea.asset_id
      WHERE el.entity_type = 'inventory_position' 
        AND el.entity_id = $1
    `, [`${warehouse_id}:${sku_code}:${location_key}`]);

        // Get confirming events
        const eventsResult = await q(`
      SELECT count(*) as cnt FROM inventory_event
      WHERE tenant_id = $1 AND warehouse_id = $2 AND sku_code = $3 AND location_key = $4
        AND created_at > NOW() - INTERVAL '7 days'
    `, [t, warehouse_id, sku_code, location_key]);

        // Check for recent mismatches
        const mismatchResult = await q(`
      SELECT count(*) as cnt FROM mismatch_item mi
      JOIN mismatch_case mc ON mi.case_id = mc.case_id
      WHERE mi.sku_code = $1 AND mi.location_key = $2
        AND mc.created_at > NOW() - INTERVAL '7 days'
    `, [sku_code, location_key]);

        // Calculate detailed confidence
        const factors = calculatePositionConfidence(
            position.last_event_ts ? new Date(position.last_event_ts) : null,
            parseInt(evidenceResult[0]?.cnt || '0'),
            parseFloat(evidenceResult[0]?.avg_quality || '0'),
            parseInt(eventsResult[0]?.cnt || '0'),
            parseInt(mismatchResult[0]?.cnt || '0') > 0
        );

        res.json({
            ok: true,
            result: {
                position: {
                    warehouse_id,
                    sku_code,
                    location_key,
                    qty: position.qty,
                    stored_confidence: position.confidence
                },
                calculated_confidence: factors.final_score,
                factors,
                recommendation: factors.final_score < 0.6
                    ? "Consider scheduling a recount"
                    : factors.final_score < 0.8
                        ? "Position confidence is moderate"
                        : "Position has high confidence"
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;

/**
 * POST /api/ai/scan
 * Cloud Fallback for Barcode Reading using Gemini Vision
 * Enhanced with multi-pass detection for better accuracy
 */
import { GoogleGenerativeAI } from '@google/generative-ai';

// Try all API keys - fallback if one is blocked
const API_KEYS = [
    process.env.GEMINI_API_KEY_3,  // New key - try first
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY
].filter(Boolean) as string[];

// Multi-pass prompts for different barcode types
const SCAN_PROMPTS = [
    // Pass 1: 1D Barcodes (most common in inventory)
    `You are a precision barcode scanner. Your ONLY task is to decode the barcode in this image.

FOCUS ON:
- 1D linear barcodes: UPC-A, UPC-E, EAN-13, EAN-8, Code128, Code39, ITF, Codabar
- Look for parallel black and white lines of varying widths

INSTRUCTIONS:
1. Locate the barcode in the image
2. Read the numeric or alphanumeric sequence encoded
3. Return ONLY the decoded value, nothing else
4. If you cannot read it clearly, return NULL

RESPONSE FORMAT: Just the code (e.g., "8683130069721" or "ABC-12345") or "NULL"`,

    // Pass 2: 2D/QR Codes
    `You are a QR code and 2D barcode scanner. Decode any 2D matrix code in this image.

FOCUS ON:
- QR codes (square patterns with positioning squares in corners)
- Data Matrix codes
- PDF417 codes
- Aztec codes

Return ONLY the decoded text content. If none found, return "NULL".`,

    // Pass 3: OCR fallback for printed codes
    `Look at this image and find any product codes, SKU numbers, serial numbers, or item identifiers.

These may be:
- Printed text near a barcode
- Stamped serial numbers
- Label text showing product codes
- Any alphanumeric identifier that looks like a product/inventory code

Return ONLY the most prominent code found. Format: just the code value, nothing else.
If nothing found, return "NULL".`
];

router.post("/scan", async (req: any, res: any) => {
    try {
        const { image } = req.body; // base64
        if (!image) return res.status(400).json({ ok: false, error: "No image provided" });

        if (API_KEYS.length === 0) return res.status(503).json({ ok: false, error: "Cloud Neural Link Offline (No Key)" });

        console.log("[AI Scan] Starting multi-pass barcode detection...");
        console.log("[AI Scan] Image size:", Math.round((image.length * 3 / 4) / 1024), "KB");
        console.log("[AI Scan] Available API keys:", API_KEYS.length);

        // Clean base64 data
        const base64Data = image.includes(',') ? image.split(',')[1] : image;

        // Detect mime type from data URL or default to jpeg
        let mimeType = "image/jpeg";
        if (image.startsWith('data:image/png')) mimeType = "image/png";
        else if (image.startsWith('data:image/webp')) mimeType = "image/webp";

        const imagePart = {
            inlineData: {
                data: base64Data,
                mimeType
            }
        };

        // Try each API key (fallback if blocked)
        for (let keyIndex = 0; keyIndex < API_KEYS.length; keyIndex++) {
            const apiKey = API_KEYS[keyIndex];
            console.log(`[AI Scan] Trying API key ${keyIndex + 1}/${API_KEYS.length}`);

            try {
                const genAI = new GoogleGenerativeAI(apiKey);
                const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });

                // Try each prompt until we get a valid result
                for (let i = 0; i < SCAN_PROMPTS.length; i++) {
                    const prompt = SCAN_PROMPTS[i];
                    const passName = i === 0 ? "1D Barcode" : i === 1 ? "QR/2D Code" : "OCR Fallback";

                    console.log(`[AI Scan] Pass ${i + 1}: ${passName}`);

                    try {
                        const result = await model.generateContent([prompt, imagePart]);
                        let text = result.response.text().trim();

                        // Clean up response
                        text = text.replace(/```/g, '').replace(/`/g, '').trim();
                        text = text.replace(/^["']|["']$/g, ''); // Remove quotes

                        console.log(`[AI Scan] Pass ${i + 1} result:`, text);

                        // Check if valid result
                        if (text && text !== 'NULL' && text.toLowerCase() !== 'null' && text.length > 2) {
                            // Validate: should be mostly alphanumeric
                            const cleanCode = text.replace(/[\s\-]/g, '');
                            if (/^[A-Za-z0-9\-_.]+$/.test(cleanCode)) {
                                console.log(`[AI Scan] SUCCESS on pass ${i + 1}: ${text}`);
                                return res.json({
                                    ok: true,
                                    result: text,
                                    method: passName,
                                    pass: i + 1
                                });
                            }
                        }
                    } catch (passError: any) {
                        // Check if it's an API key error (403)
                        if (passError.message?.includes('403') || passError.message?.includes('leaked')) {
                            console.error(`[AI Scan] API Key ${keyIndex + 1} blocked, trying next key...`);
                            break; // Break inner loop to try next API key
                        }
                        console.error(`[AI Scan] Pass ${i + 1} error:`, passError.message);
                        // Continue to next pass
                    }
                }
            } catch (keyError: any) {
                // Key-level error (e.g., invalid key format)
                console.error(`[AI Scan] API Key ${keyIndex + 1} error:`, keyError.message);
                if (keyError.message?.includes('403') || keyError.message?.includes('leaked')) {
                    continue; // Try next key
                }
                // For other errors, continue to next key
            }
        }

        // All passes and keys failed
        console.log("[AI Scan] All passes failed - no code detected");
        return res.json({
            ok: false,
            error: "No barcode or code found in image after multiple detection attempts"
        });

    } catch (e: any) {
        console.error("[AI Scan] Fatal Error:", e);
        res.status(500).json({ ok: false, error: e.message });
    }
});
