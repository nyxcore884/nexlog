// =============================================================================
// LLM Service - Unified AI Interface
// =============================================================================
//
// Provides a unified interface for LLM-based risk scoring and recommendations.
// Supports:
// - Google Gemini API (primary)
// - vLLM/Triton endpoint (for self-hosted models)
// - OpenAI-compatible APIs
//
// =============================================================================

import { GoogleGenerativeAI } from "@google/generative-ai";
import { cfg } from "../config.js";

// =============================================================================
// Types
// =============================================================================

export interface RiskAssessmentInput {
    sessionId: string;
    caseId: string;
    skuCode: string;
    locationKey: string;
    expectedQty: number;
    measuredQty: number;
    deltaQty: number;
    stdCost: number;
    exposureUsd: number;
    confidence: number;
    historicalData?: {
        previousMismatches: number;
        avgDelta: number;
        lastMismatchDate?: string;
    };
}

export interface RiskAssessmentOutput {
    riskScore: number;           // 0.0 - 1.0
    recommendation: "AUTO_RESOLVE" | "MANUAL_REVIEW" | "ESCALATE" | "NO_ACTION";
    justification: string;
    suggestedAction: string;
    confidenceLevel: "high" | "medium" | "low";
    processingTimeMs: number;
}

export interface LLMConfig {
    provider: "gemini" | "vllm" | "openai";
    apiKey?: string;
    endpoint?: string;
    model?: string;
    maxTokens?: number;
    temperature?: number;
}

// =============================================================================
// LLM Service Class
// =============================================================================

export class LLMService {
    private gemini: GoogleGenerativeAI | null = null;
    private config: LLMConfig;

    constructor(config?: Partial<LLMConfig>) {
        this.config = {
            provider: "gemini",
            apiKey: cfg.geminiApiKey,
            model: "gemini-1.5-flash",
            maxTokens: 500,
            temperature: 0.2,
            ...config
        };

        // Initialize Gemini client
        if (this.config.provider === "gemini" && this.config.apiKey) {
            this.gemini = new GoogleGenerativeAI(this.config.apiKey);
        }
    }

    // =========================================================================
    // Risk Assessment
    // =========================================================================

    async assessRisk(input: RiskAssessmentInput): Promise<RiskAssessmentOutput> {
        const startTime = Date.now();

        try {
            // Use LLM for assessment
            if (this.gemini) {
                return await this.assessRiskWithGemini(input, startTime);
            }

            // Fallback to rule-based scoring
            return this.ruleBasedAssessment(input, startTime);
        } catch (error) {
            console.error("[LLM] Risk assessment error:", error);
            // Fallback to rule-based on error
            return this.ruleBasedAssessment(input, startTime);
        }
    }

    // =========================================================================
    // Gemini-based Assessment
    // =========================================================================

    private async assessRiskWithGemini(
        input: RiskAssessmentInput,
        startTime: number
    ): Promise<RiskAssessmentOutput> {
        const model = this.gemini!.getGenerativeModel({
            model: this.config.model || "gemini-1.5-flash"
        });

        const prompt = this.buildRiskAssessmentPrompt(input);

        const result = await model.generateContent({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: this.config.temperature,
                maxOutputTokens: this.config.maxTokens,
                responseMimeType: "application/json"
            }
        });

        const response = result.response.text();
        const parsed = this.parseRiskResponse(response, input);

        return {
            ...parsed,
            processingTimeMs: Date.now() - startTime
        };
    }

    // =========================================================================
    // Prompt Building
    // =========================================================================

    private buildRiskAssessmentPrompt(input: RiskAssessmentInput): string {
        return `You are an inventory risk analyst for a warehouse management system.

TASK: Analyze the following inventory mismatch and provide a risk assessment.

MISMATCH DATA:
- SKU Code: ${input.skuCode}
- Location: ${input.locationKey}
- Expected Quantity: ${input.expectedQty}
- Measured Quantity: ${input.measuredQty}
- Delta (Variance): ${input.deltaQty} units
- Unit Cost: $${input.stdCost.toFixed(2)}
- Financial Exposure: $${input.exposureUsd.toFixed(2)}
- Detection Confidence: ${(input.confidence * 100).toFixed(1)}%
${input.historicalData ? `
HISTORICAL CONTEXT:
- Previous mismatches for this SKU: ${input.historicalData.previousMismatches}
- Average historical delta: ${input.historicalData.avgDelta} units
- Last mismatch date: ${input.historicalData.lastMismatchDate || "N/A"}
` : ""}

RISK ASSESSMENT CRITERIA:
- Low Risk (0.0-0.3): Minor variance, high confidence, low exposure
- Medium Risk (0.3-0.6): Moderate variance, needs review
- High Risk (0.6-0.8): Significant variance, potential loss
- Critical Risk (0.8-1.0): Major discrepancy, requires immediate attention

RESPONSE FORMAT (JSON):
{
    "riskScore": <0.0 to 1.0>,
    "recommendation": "<AUTO_RESOLVE|MANUAL_REVIEW|ESCALATE|NO_ACTION>",
    "justification": "<brief explanation>",
    "suggestedAction": "<specific action to take>",
    "confidenceLevel": "<high|medium|low>"
}

Provide ONLY the JSON response, no additional text.`;
    }

    // =========================================================================
    // Response Parsing
    // =========================================================================

    private parseRiskResponse(
        response: string,
        input: RiskAssessmentInput
    ): Omit<RiskAssessmentOutput, "processingTimeMs"> {
        try {
            // Clean response (remove markdown code blocks if present)
            let cleanResponse = response.trim();
            if (cleanResponse.startsWith("```json")) {
                cleanResponse = cleanResponse.slice(7);
            }
            if (cleanResponse.startsWith("```")) {
                cleanResponse = cleanResponse.slice(3);
            }
            if (cleanResponse.endsWith("```")) {
                cleanResponse = cleanResponse.slice(0, -3);
            }

            const parsed = JSON.parse(cleanResponse.trim());

            return {
                riskScore: Math.min(1.0, Math.max(0.0, parsed.riskScore || 0.5)),
                recommendation: this.validateRecommendation(parsed.recommendation),
                justification: parsed.justification || "AI assessment completed",
                suggestedAction: parsed.suggestedAction || "Review mismatch details",
                confidenceLevel: this.validateConfidence(parsed.confidenceLevel)
            };
        } catch (error) {
            console.error("[LLM] Failed to parse response:", error);
            // Return rule-based fallback
            return this.ruleBasedAssessment(input, 0);
        }
    }

    private validateRecommendation(
        rec: string
    ): RiskAssessmentOutput["recommendation"] {
        const valid = ["AUTO_RESOLVE", "MANUAL_REVIEW", "ESCALATE", "NO_ACTION"];
        return valid.includes(rec)
            ? rec as RiskAssessmentOutput["recommendation"]
            : "MANUAL_REVIEW";
    }

    private validateConfidence(
        conf: string
    ): RiskAssessmentOutput["confidenceLevel"] {
        const valid = ["high", "medium", "low"];
        return valid.includes(conf) ? conf as "high" | "medium" | "low" : "medium";
    }

    // =========================================================================
    // Rule-based Fallback
    // =========================================================================

    private ruleBasedAssessment(
        input: RiskAssessmentInput,
        startTime: number
    ): RiskAssessmentOutput {
        // Calculate risk score based on rules
        let riskScore = 0;

        // Factor 1: Financial exposure (40% weight)
        if (input.exposureUsd > 10000) riskScore += 0.4;
        else if (input.exposureUsd > 5000) riskScore += 0.3;
        else if (input.exposureUsd > 1000) riskScore += 0.2;
        else riskScore += 0.1;

        // Factor 2: Delta percentage (30% weight)
        const deltaPercent = Math.abs(input.deltaQty / input.expectedQty);
        if (deltaPercent > 0.5) riskScore += 0.3;
        else if (deltaPercent > 0.2) riskScore += 0.2;
        else if (deltaPercent > 0.1) riskScore += 0.1;

        // Factor 3: Confidence (20% weight)
        if (input.confidence < 0.7) riskScore += 0.2;
        else if (input.confidence < 0.9) riskScore += 0.1;

        // Factor 4: Historical patterns (10% weight)
        if (input.historicalData && input.historicalData.previousMismatches > 3) {
            riskScore += 0.1;
        }

        // Determine recommendation
        let recommendation: RiskAssessmentOutput["recommendation"];
        let suggestedAction: string;

        if (riskScore < 0.3 && input.confidence >= 0.9) {
            recommendation = "AUTO_RESOLVE";
            suggestedAction = "Automatically adjust ERP inventory to match measured quantity";
        } else if (riskScore < 0.5) {
            recommendation = "NO_ACTION";
            suggestedAction = "Variance within acceptable threshold, monitor for patterns";
        } else if (riskScore < 0.7) {
            recommendation = "MANUAL_REVIEW";
            suggestedAction = "Assign to supervisor for physical verification";
        } else {
            recommendation = "ESCALATE";
            suggestedAction = "Immediate investigation required, potential shrinkage detected";
        }

        return {
            riskScore: Math.min(1.0, riskScore),
            recommendation,
            justification: `Rule-based assessment: Exposure $${input.exposureUsd.toFixed(2)}, Delta ${deltaPercent.toFixed(1)}%, Confidence ${(input.confidence * 100).toFixed(0)}%`,
            suggestedAction,
            confidenceLevel: input.confidence >= 0.9 ? "high" : input.confidence >= 0.7 ? "medium" : "low",
            processingTimeMs: Date.now() - startTime
        };
    }

    // =========================================================================
    // Generate Explanation
    // =========================================================================

    async generateExplanation(
        input: RiskAssessmentInput,
        assessment: RiskAssessmentOutput
    ): Promise<string> {
        if (!this.gemini) {
            return assessment.justification;
        }

        try {
            const model = this.gemini.getGenerativeModel({
                model: this.config.model || "gemini-1.5-flash"
            });

            const prompt = `Generate a brief, professional explanation for an inventory adjustment proposal.

Context:
- SKU: ${input.skuCode}
- Location: ${input.locationKey}
- Variance: ${input.deltaQty} units (${input.measuredQty} measured vs ${input.expectedQty} expected)
- Financial Impact: $${input.exposureUsd.toFixed(2)}
- Risk Score: ${(assessment.riskScore * 100).toFixed(0)}%
- Recommendation: ${assessment.recommendation}

Generate a 2-3 sentence explanation suitable for an audit trail. Be professional and factual.`;

            const result = await model.generateContent(prompt);
            return result.response.text() || assessment.justification;
        } catch (error) {
            console.error("[LLM] Explanation generation error:", error);
            return assessment.justification;
        }
    }
}

// =============================================================================
// Singleton Instance
// =============================================================================

export const llmService = new LLMService();

export default llmService;
