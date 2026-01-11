// =============================================================================
// Tower Routes - Risk Scoring & AI Brain Endpoints
// =============================================================================
//
// The "Control Tower" endpoints for AI-powered risk assessment and
// recommendation generation. These endpoints integrate with the LLM service
// to provide intelligent decision support.
//
// Endpoints:
// - POST /tower/score     - Score a single mismatch case
// - POST /tower/batch     - Batch score multiple cases
// - GET  /tower/stats     - Get AI scoring statistics
// - POST /tower/explain   - Generate explanation for a decision
//
// =============================================================================

import { Router } from "express";
import { z } from "zod";
import { q } from "../db.js";
import { llmService, RiskAssessmentInput } from "../services/llmService.js";

const router = Router();

// =============================================================================
// Schemas
// =============================================================================

const ScoreRequestSchema = z.object({
    caseId: z.string().optional(),
    sessionId: z.string().optional(),
    skuCode: z.string(),
    locationKey: z.string(),
    expectedQty: z.number(),
    measuredQty: z.number(),
    stdCost: z.number().default(10),
    confidence: z.number().default(1.0),
    includeHistory: z.boolean().default(true)
});

const BatchScoreRequestSchema = z.object({
    cases: z.array(ScoreRequestSchema),
    parallel: z.boolean().default(false)
});

// =============================================================================
// POST /tower/score - Score a single mismatch case
// =============================================================================

router.post("/tower/score", async (req: any, res: any) => {
    try {
        const body = ScoreRequestSchema.parse(req.body);
        const tenantId = req.user?.tenantId || "demo";

        // Prepare input for LLM service
        const deltaQty = body.measuredQty - body.expectedQty;
        const exposureUsd = Math.abs(deltaQty) * body.stdCost;

        // Fetch historical data if requested
        let historicalData;
        if (body.includeHistory && body.skuCode) {
            const historyResult = await q(
                `SELECT 
                    COUNT(*) as previous_mismatches,
                    AVG(ABS(delta_qty)) as avg_delta,
                    MAX(created_at) as last_mismatch_date
                 FROM mismatch_cases 
                 WHERE tenant_id = $1 AND sku_code = $2 AND status != 'resolved'
                 GROUP BY sku_code`,
                [tenantId, body.skuCode]
            );

            if (historyResult.length > 0) {
                const row = historyResult[0];
                historicalData = {
                    previousMismatches: parseInt(row.previous_mismatches) || 0,
                    avgDelta: parseFloat(row.avg_delta) || 0,
                    lastMismatchDate: row.last_mismatch_date?.toISOString()
                };
            }
        }

        const input: RiskAssessmentInput = {
            sessionId: body.sessionId || "manual",
            caseId: body.caseId || `CASE-${Date.now()}`,
            skuCode: body.skuCode,
            locationKey: body.locationKey,
            expectedQty: body.expectedQty,
            measuredQty: body.measuredQty,
            deltaQty,
            stdCost: body.stdCost,
            exposureUsd,
            confidence: body.confidence,
            historicalData
        };

        // Get AI assessment
        const assessment = await llmService.assessRisk(input);

        // Log to AI learning table for future model improvement
        await q(
            `INSERT INTO ai_learning_log 
             (tenant_id, case_id, model_name, model_version, input_data, output_data, risk_score, recommendation)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                tenantId,
                input.caseId,
                "gemini-1.5-flash",
                "v1",
                JSON.stringify(input),
                JSON.stringify(assessment),
                assessment.riskScore,
                assessment.recommendation
            ]
        );

        res.json({
            ok: true,
            input: {
                skuCode: input.skuCode,
                locationKey: input.locationKey,
                deltaQty: input.deltaQty,
                exposureUsd: input.exposureUsd
            },
            assessment,
            metadata: {
                hasHistoricalData: !!historicalData,
                processingTimeMs: assessment.processingTimeMs
            }
        });
    } catch (error: any) {
        console.error("[Tower] Score error:", error);
        res.status(400).json({
            ok: false,
            error: error.message || "Failed to score case"
        });
    }
});

// =============================================================================
// POST /tower/batch - Batch score multiple cases
// =============================================================================

router.post("/tower/batch", async (req: any, res: any) => {
    try {
        const body = BatchScoreRequestSchema.parse(req.body);
        const tenantId = req.user?.tenantId || "demo";
        const startTime = Date.now();

        const results = [];

        for (const caseData of body.cases) {
            const deltaQty = caseData.measuredQty - caseData.expectedQty;
            const exposureUsd = Math.abs(deltaQty) * caseData.stdCost;

            const input: RiskAssessmentInput = {
                sessionId: caseData.sessionId || "batch",
                caseId: caseData.caseId || `BATCH-${Date.now()}-${results.length}`,
                skuCode: caseData.skuCode,
                locationKey: caseData.locationKey,
                expectedQty: caseData.expectedQty,
                measuredQty: caseData.measuredQty,
                deltaQty,
                stdCost: caseData.stdCost,
                exposureUsd,
                confidence: caseData.confidence
            };

            const assessment = await llmService.assessRisk(input);
            results.push({
                caseId: input.caseId,
                skuCode: input.skuCode,
                assessment
            });
        }

        res.json({
            ok: true,
            count: results.length,
            results,
            totalProcessingTimeMs: Date.now() - startTime
        });
    } catch (error: any) {
        console.error("[Tower] Batch score error:", error);
        res.status(400).json({
            ok: false,
            error: error.message || "Failed to batch score cases"
        });
    }
});

// =============================================================================
// GET /tower/stats - Get AI scoring statistics
// =============================================================================

router.get("/tower/stats", async (req: any, res: any) => {
    try {
        const tenantId = req.user?.tenantId || "demo";

        const stats = await q(
            `SELECT 
                COUNT(*) as total_assessments,
                AVG(risk_score) as avg_risk_score,
                COUNT(CASE WHEN recommendation = 'AUTO_RESOLVE' THEN 1 END) as auto_resolved,
                COUNT(CASE WHEN recommendation = 'MANUAL_REVIEW' THEN 1 END) as manual_review,
                COUNT(CASE WHEN recommendation = 'ESCALATE' THEN 1 END) as escalated,
                COUNT(CASE WHEN human_decision IS NOT NULL THEN 1 END) as with_feedback,
                AVG(CASE WHEN feedback_score IS NOT NULL THEN feedback_score END) as avg_feedback
             FROM ai_learning_log 
             WHERE tenant_id = $1 AND created_at > NOW() - INTERVAL '30 days'`,
            [tenantId]
        );

        const row = stats[0] || {};

        res.json({
            ok: true,
            stats: {
                totalAssessments: parseInt(row.total_assessments) || 0,
                avgRiskScore: parseFloat(row.avg_risk_score) || 0,
                recommendations: {
                    autoResolved: parseInt(row.auto_resolved) || 0,
                    manualReview: parseInt(row.manual_review) || 0,
                    escalated: parseInt(row.escalated) || 0
                },
                feedback: {
                    withFeedback: parseInt(row.with_feedback) || 0,
                    avgScore: parseFloat(row.avg_feedback) || 0
                },
                period: "last_30_days"
            }
        });
    } catch (error: any) {
        console.error("[Tower] Stats error:", error);
        res.status(500).json({
            ok: false,
            error: error.message || "Failed to get stats"
        });
    }
});

// =============================================================================
// POST /tower/explain - Generate explanation for a decision
// =============================================================================

router.post("/tower/explain", async (req: any, res: any) => {
    try {
        const { caseId } = req.body;
        const tenantId = req.user?.tenantId || "demo";

        // Fetch the case and assessment
        const logResult = await q(
            `SELECT input_data, output_data 
             FROM ai_learning_log 
             WHERE tenant_id = $1 AND case_id = $2 
             ORDER BY created_at DESC LIMIT 1`,
            [tenantId, caseId]
        );

        if (logResult.length === 0) {
            return res.status(404).json({
                ok: false,
                error: "Case not found in AI log"
            });
        }

        const { input_data, output_data } = logResult[0];
        const explanation = await llmService.generateExplanation(
            input_data as RiskAssessmentInput,
            output_data
        );

        res.json({
            ok: true,
            caseId,
            explanation
        });
    } catch (error: any) {
        console.error("[Tower] Explain error:", error);
        res.status(500).json({
            ok: false,
            error: error.message || "Failed to generate explanation"
        });
    }
});

// =============================================================================
// POST /tower/feedback - Record human decision for learning
// =============================================================================

router.post("/tower/feedback", async (req: any, res: any) => {
    try {
        const { caseId, humanDecision, feedbackScore, notes } = req.body;
        const tenantId = req.user?.tenantId || "demo";
        const actor = req.user?.email || "anonymous";

        await q(
            `UPDATE ai_learning_log 
             SET human_decision = $3, feedback_score = $4
             WHERE tenant_id = $1 AND case_id = $2`,
            [tenantId, caseId, humanDecision, feedbackScore]
        );

        // Log to audit trail
        await q(
            `INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, details)
             VALUES ($1, $2, 'ai_feedback', 'ai_learning_log', $3, $4)`,
            [tenantId, actor, caseId, JSON.stringify({ humanDecision, feedbackScore, notes })]
        );

        res.json({
            ok: true,
            message: "Feedback recorded successfully"
        });
    } catch (error: any) {
        console.error("[Tower] Feedback error:", error);
        res.status(500).json({
            ok: false,
            error: error.message || "Failed to record feedback"
        });
    }
});

export default router;
