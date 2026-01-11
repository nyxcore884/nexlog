/**
 * NYX AI Intelligence Engine
 * Phase 1B: Confidence Scoring, Pattern Learning, Auto-Approval Rules
 */

// ========================================
// 1B.1: Confidence Scoring Engine
// ========================================

export interface ConfidenceFactors {
    base_score: number;
    time_decay: number;
    evidence_boost: number;
    confirmation_boost: number;
    pattern_penalty: number;
    final_score: number;
    explanation: string[];
}

/**
 * Calculate confidence score for an inventory position
 * Factors: time since last event, evidence quality, confirming events
 */
export function calculatePositionConfidence(
    lastEventTs: Date | null,
    evidenceCount: number,
    evidenceQualityAvg: number,
    confirmingEventCount: number,
    hasRecentMismatch: boolean
): ConfidenceFactors {
    const factors: ConfidenceFactors = {
        base_score: 0.7,
        time_decay: 0,
        evidence_boost: 0,
        confirmation_boost: 0,
        pattern_penalty: 0,
        final_score: 0,
        explanation: []
    };

    // Time decay: confidence drops over time without verification
    if (lastEventTs) {
        const hoursSinceEvent = (Date.now() - lastEventTs.getTime()) / (1000 * 60 * 60);

        // Decay formula: exponential decay with half-life of 168 hours (1 week)
        const halfLife = 168; // hours
        factors.time_decay = Math.exp(-0.693 * hoursSinceEvent / halfLife) - 1; // -1 to 0 range

        if (hoursSinceEvent < 24) {
            factors.explanation.push("Recently verified (within 24h)");
        } else if (hoursSinceEvent < 168) {
            factors.explanation.push(`Verified ${Math.floor(hoursSinceEvent / 24)} days ago`);
        } else {
            factors.explanation.push("Stale: not verified in over a week");
        }
    } else {
        factors.time_decay = -0.3;
        factors.explanation.push("No verification history");
    }

    // Evidence boost: more evidence = higher confidence
    if (evidenceCount > 0) {
        factors.evidence_boost = Math.min(0.15, evidenceCount * 0.05);
        factors.explanation.push(`${evidenceCount} evidence attachment(s)`);

        // Quality multiplier
        if (evidenceQualityAvg > 0.8) {
            factors.evidence_boost *= 1.2;
            factors.explanation.push("High-quality evidence");
        } else if (evidenceQualityAvg < 0.5) {
            factors.evidence_boost *= 0.5;
            factors.explanation.push("Low-quality evidence - consider recapture");
        }
    }

    // Confirmation boost: multiple events confirming same state
    if (confirmingEventCount > 1) {
        factors.confirmation_boost = Math.min(0.1, (confirmingEventCount - 1) * 0.03);
        factors.explanation.push(`${confirmingEventCount} confirming events`);
    }

    // Pattern penalty: recent mismatches lower confidence
    if (hasRecentMismatch) {
        factors.pattern_penalty = -0.2;
        factors.explanation.push("Recent mismatch at this location");
    }

    // Calculate final score
    factors.final_score = Math.max(0, Math.min(1,
        factors.base_score +
        factors.time_decay +
        factors.evidence_boost +
        factors.confirmation_boost +
        factors.pattern_penalty
    ));

    return factors;
}

/**
 * Batch update confidence scores for all inventory positions
 * Called periodically (e.g., every hour) to apply time decay
 */
export function getConfidenceDecaySQL(): string {
    return `
    UPDATE inventory_onhand
    SET confidence = GREATEST(0.1, 
      confidence * EXP(-0.693 * EXTRACT(EPOCH FROM (NOW() - last_event_ts)) / (168 * 3600))
    )
    WHERE last_event_ts IS NOT NULL
      AND last_event_ts < NOW() - INTERVAL '1 hour'
  `;
}

// ========================================
// 1B.2: Advanced Pattern Classification
// ========================================

export interface MismatchPattern {
    pattern_id: string;
    name: string;
    description: string;
    indicators: PatternIndicator[];
    classification: string;
    severity_modifier: number;
    recommended_action: string;
}

export interface PatternIndicator {
    field: string;
    operator: 'eq' | 'gt' | 'lt' | 'gte' | 'lte' | 'between' | 'in' | 'contains';
    value: any;
    weight: number;
}

// Built-in patterns for mismatch classification
export const MISMATCH_PATTERNS: MismatchPattern[] = [
    {
        pattern_id: 'PAT-001',
        name: 'Systematic Short Pick',
        description: 'Multiple items with small negative deltas, suggesting picker consistently under-counts',
        indicators: [
            { field: 'item_count', operator: 'gte', value: 3, weight: 0.3 },
            { field: 'all_deltas_negative', operator: 'eq', value: true, weight: 0.4 },
            { field: 'max_abs_delta', operator: 'lte', value: 5, weight: 0.3 }
        ],
        classification: 'likely_mispick',
        severity_modifier: 0,
        recommended_action: 'recount'
    },
    {
        pattern_id: 'PAT-002',
        name: 'Label Swap',
        description: 'Two items with opposite deltas at same location, suggesting label confusion',
        indicators: [
            { field: 'item_count', operator: 'eq', value: 2, weight: 0.3 },
            { field: 'opposite_deltas', operator: 'eq', value: true, weight: 0.5 },
            { field: 'same_location', operator: 'eq', value: true, weight: 0.2 }
        ],
        classification: 'label_issue',
        severity_modifier: -1,
        recommended_action: 'verify_labels'
    },
    {
        pattern_id: 'PAT-003',
        name: 'High Value Shrinkage',
        description: 'Single high-value item missing, potential theft indicator',
        indicators: [
            { field: 'item_count', operator: 'eq', value: 1, weight: 0.2 },
            { field: 'delta', operator: 'lt', value: 0, weight: 0.3 },
            { field: 'financial_exposure', operator: 'gte', value: 5000, weight: 0.5 }
        ],
        classification: 'theft_risk',
        severity_modifier: 2,
        recommended_action: 'escalate'
    },
    {
        pattern_id: 'PAT-004',
        name: 'Receiving Error',
        description: 'Positive delta shortly after receiving, goods may not have been properly put away',
        indicators: [
            { field: 'all_deltas_positive', operator: 'eq', value: true, weight: 0.3 },
            { field: 'recent_receipt', operator: 'eq', value: true, weight: 0.4 },
            { field: 'location_is_staging', operator: 'eq', value: false, weight: 0.3 }
        ],
        classification: 'process_error',
        severity_modifier: 0,
        recommended_action: 'check_receipts'
    },
    {
        pattern_id: 'PAT-005',
        name: 'Cycle Count Variance',
        description: 'Normal variance expected during routine counting',
        indicators: [
            { field: 'detection_method', operator: 'eq', value: 'manual_count', weight: 0.3 },
            { field: 'max_abs_delta', operator: 'lte', value: 2, weight: 0.4 },
            { field: 'financial_exposure', operator: 'lt', value: 100, weight: 0.3 }
        ],
        classification: 'count_error',
        severity_modifier: -1,
        recommended_action: 'auto_approve'
    }
];

export interface PatternMatchResult {
    pattern: MismatchPattern | null;
    match_score: number;
    matched_indicators: string[];
    classification: string;
    confidence: number;
    explanation: string;
}

/**
 * Match a mismatch case against known patterns
 */
export function matchPattern(caseData: {
    items: any[];
    financial_exposure: number;
    detection_method?: string;
    recent_receipt?: boolean;
}): PatternMatchResult {
    const { items, financial_exposure, detection_method, recent_receipt } = caseData;

    // Compute derived features
    const features = {
        item_count: items.length,
        all_deltas_negative: items.every(i => i.delta < 0),
        all_deltas_positive: items.every(i => i.delta > 0),
        max_abs_delta: Math.max(...items.map(i => Math.abs(i.delta))),
        opposite_deltas: items.length === 2 &&
            ((items[0].delta > 0 && items[1].delta < 0) || (items[0].delta < 0 && items[1].delta > 0)),
        same_location: items.length > 1 && items.every(i => i.location_key === items[0].location_key),
        financial_exposure,
        detection_method,
        recent_receipt,
        delta: items.length === 1 ? items[0].delta : null,
        location_is_staging: items.some(i => i.location_key?.startsWith('STAGE'))
    };

    let bestMatch: PatternMatchResult = {
        pattern: null,
        match_score: 0,
        matched_indicators: [],
        classification: 'unknown',
        confidence: 0.5,
        explanation: 'No pattern matched'
    };

    for (const pattern of MISMATCH_PATTERNS) {
        let score = 0;
        const matched: string[] = [];

        for (const indicator of pattern.indicators) {
            const fieldValue = (features as any)[indicator.field];
            let isMatch = false;

            switch (indicator.operator) {
                case 'eq': isMatch = fieldValue === indicator.value; break;
                case 'gt': isMatch = fieldValue > indicator.value; break;
                case 'lt': isMatch = fieldValue < indicator.value; break;
                case 'gte': isMatch = fieldValue >= indicator.value; break;
                case 'lte': isMatch = fieldValue <= indicator.value; break;
                case 'in': isMatch = indicator.value.includes(fieldValue); break;
                case 'contains': isMatch = String(fieldValue).includes(indicator.value); break;
            }

            if (isMatch) {
                score += indicator.weight;
                matched.push(indicator.field);
            }
        }

        if (score > bestMatch.match_score) {
            bestMatch = {
                pattern,
                match_score: score,
                matched_indicators: matched,
                classification: pattern.classification,
                confidence: Math.min(0.95, 0.5 + score * 0.5),
                explanation: pattern.description
            };
        }
    }

    return bestMatch;
}

// ========================================
// 1B.3: Auto-Approval Rules Engine
// ========================================

export interface ApprovalRule {
    rule_id: string;
    name: string;
    description: string;
    priority: number;
    conditions: RuleCondition[];
    action: 'auto_approve' | 'auto_reject' | 'require_recount' | 'escalate' | 'hold';
    reason: string;
    enabled: boolean;
}

export interface RuleCondition {
    field: string;
    operator: 'eq' | 'neq' | 'gt' | 'lt' | 'gte' | 'lte' | 'in' | 'between';
    value: any;
}

// Default auto-approval rules
export const AUTO_APPROVAL_RULES: ApprovalRule[] = [
    {
        rule_id: 'RULE-001',
        name: 'Low Value Auto-Approve',
        description: 'Automatically approve mismatches with low financial exposure and high confidence',
        priority: 100,
        conditions: [
            { field: 'financial_exposure', operator: 'lt', value: 50 },
            { field: 'confidence_score', operator: 'gte', value: 0.9 },
            { field: 'severity', operator: 'in', value: ['low'] }
        ],
        action: 'auto_approve',
        reason: 'Low value mismatch with high confidence - automatically approved',
        enabled: true
    },
    {
        rule_id: 'RULE-002',
        name: 'Count Error Auto-Approve',
        description: 'Auto-approve small count errors from routine cycle counts',
        priority: 90,
        conditions: [
            { field: 'classification', operator: 'eq', value: 'count_error' },
            { field: 'max_abs_delta', operator: 'lte', value: 2 },
            { field: 'financial_exposure', operator: 'lt', value: 100 }
        ],
        action: 'auto_approve',
        reason: 'Routine count variance within acceptable threshold',
        enabled: true
    },
    {
        rule_id: 'RULE-003',
        name: 'Theft Risk Escalate',
        description: 'Escalate potential theft cases to security',
        priority: 200,
        conditions: [
            { field: 'classification', operator: 'eq', value: 'theft_risk' }
        ],
        action: 'escalate',
        reason: 'Potential theft indicator - escalated for investigation',
        enabled: true
    },
    {
        rule_id: 'RULE-004',
        name: 'Low Confidence Recount',
        description: 'Require recount when confidence is below threshold',
        priority: 150,
        conditions: [
            { field: 'confidence_score', operator: 'lt', value: 0.6 }
        ],
        action: 'require_recount',
        reason: 'Low confidence score - recount required to verify',
        enabled: true
    },
    {
        rule_id: 'RULE-005',
        name: 'High Exposure Hold',
        description: 'Hold high-value cases for manual review',
        priority: 180,
        conditions: [
            { field: 'financial_exposure', operator: 'gte', value: 1000 },
            { field: 'severity', operator: 'in', value: ['high', 'critical'] }
        ],
        action: 'hold',
        reason: 'High financial exposure - requires manual approval',
        enabled: true
    },
    {
        rule_id: 'RULE-006',
        name: 'Repeated Location Auto-Reject',
        description: 'Auto-reject if same location has had 3+ mismatches this week',
        priority: 160,
        conditions: [
            { field: 'location_mismatch_count_7d', operator: 'gte', value: 3 }
        ],
        action: 'escalate',
        reason: 'Location has repeated mismatches - requires investigation',
        enabled: true
    }
];

export interface RuleEvaluationResult {
    rule: ApprovalRule | null;
    action: string;
    reason: string;
    auto_decision: boolean;
    explanation: string[];
}

/**
 * Evaluate a mismatch case against all rules
 * Returns the highest-priority matching rule
 */
export function evaluateRules(caseData: {
    financial_exposure: number;
    confidence_score: number;
    severity: string;
    classification: string;
    max_abs_delta: number;
    location_mismatch_count_7d?: number;
}, customRules?: ApprovalRule[]): RuleEvaluationResult {
    const rules = customRules || AUTO_APPROVAL_RULES;
    const enabledRules = rules.filter(r => r.enabled).sort((a, b) => b.priority - a.priority);

    for (const rule of enabledRules) {
        let allConditionsMet = true;
        const explanation: string[] = [];

        for (const condition of rule.conditions) {
            const fieldValue = (caseData as any)[condition.field];
            let conditionMet = false;

            switch (condition.operator) {
                case 'eq': conditionMet = fieldValue === condition.value; break;
                case 'neq': conditionMet = fieldValue !== condition.value; break;
                case 'gt': conditionMet = fieldValue > condition.value; break;
                case 'lt': conditionMet = fieldValue < condition.value; break;
                case 'gte': conditionMet = fieldValue >= condition.value; break;
                case 'lte': conditionMet = fieldValue <= condition.value; break;
                case 'in': conditionMet = condition.value.includes(fieldValue); break;
                case 'between': conditionMet = fieldValue >= condition.value[0] && fieldValue <= condition.value[1]; break;
            }

            if (conditionMet) {
                explanation.push(`${condition.field} ${condition.operator} ${JSON.stringify(condition.value)}: ✓`);
            } else {
                allConditionsMet = false;
                break;
            }
        }

        if (allConditionsMet) {
            return {
                rule,
                action: rule.action,
                reason: rule.reason,
                auto_decision: ['auto_approve', 'auto_reject'].includes(rule.action),
                explanation
            };
        }
    }

    // No rule matched - default to hold for manual review
    return {
        rule: null,
        action: 'hold',
        reason: 'No auto-approval rule matched - requires manual review',
        auto_decision: false,
        explanation: ['No matching rule found']
    };
}

import { GoogleGenerativeAI } from '@google/generative-ai';

// Initialize Gemini
const API_KEY = process.env.GEMINI_API_KEY_2 || process.env.GEMINI_API_KEY || "";
const genAI = new GoogleGenerativeAI(API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash-001", generationConfig: { responseMimeType: "application/json" } });

// ... existing interfaces ...

// ========================================
// Combined AI Recommendation
// ========================================

export interface AIRecommendation {
    case_id: string;
    classification: string;
    confidence: number;
    recommended_action: string;
    auto_decision: boolean;
    reason: string;
    pattern_match: any; // Legacy
    rule_evaluation: any; // Legacy
    risk_factors: string[];
    next_steps: string[];
}

/**
 * Generate AI Recommendation for a mismatch case
 * Uses Gemini LLM to analyze the situation instead of hardcoded rules.
 */
export async function generateRecommendation(
    caseId: string,
    items: any[],
    financialExposure: number,
    detectionMethod: string
): Promise<AIRecommendation> {

    // 1. Construct the Prompt
    const itemDetails = items.map(i =>
        `- SKU: ${i.sku || 'Unknown'} (Expected: ${i.expected_qty}, Observed: ${i.observed_qty}, Delta: ${i.delta}) @ ${i.location_key}`
    ).join('\n');

    const prompt = `
    You are the NYX Inventory Intelligence Engine. Analyze this mismatch case.
    
    CONTEXT:
    Case ID: ${caseId}
    Financial Exposure: $${financialExposure}
    Discovery Method: ${detectionMethod}
    
    ITEMS involved:
    ${itemDetails}
    
    TASK:
    Classify this mismatch (Theft, Process Error, Count Error, or Label Issue).
    Assess confidence (0.0 to 1.0).
    Recommend an action (auto_approve, require_recount, escalate).
    
    OUTPUT JSON ONLY:
    {
      "classification": "string",
      "confidence": number,
      "recommended_action": "string",
      "reason": "string",
      "risk_factors": ["string"],
      "next_steps": ["string"]
    }
    `;

    try {
        // 2. Call Gemini
        const result = await model.generateContent(prompt);
        const responseText = result.response.text();
        const analysis = JSON.parse(responseText);

        // 3. Map to AIRecommendation interface
        return {
            case_id: caseId,
            classification: analysis.classification || 'unknown',
            confidence: analysis.confidence || 0.5,
            recommended_action: analysis.recommended_action || 'escalate',
            auto_decision: analysis.recommended_action === 'auto_approve',
            reason: analysis.reason || 'AI Analysis Completed',
            pattern_match: null as any, // Legacy field
            rule_evaluation: null as any, // Legacy field
            risk_factors: analysis.risk_factors || [],
            next_steps: analysis.next_steps || ['Review manually']
        };

    } catch (error) {
        console.error("AI Intelligence Error:", error);
        // Fallback to safe default
        return {
            case_id: caseId,
            classification: 'system_error',
            confidence: 0,
            recommended_action: 'escalate',
            auto_decision: false,
            reason: 'Neural Node Offline - Fallback to manual',
            pattern_match: null as any,
            rule_evaluation: null as any,
            risk_factors: ['System Error'],
            next_steps: ['Check backend logs']
        };
    }
}

function determineSeverityFromExposure(exposure: number): string {
    if (exposure >= 10000) return 'critical';
    if (exposure >= 1000) return 'high';
    if (exposure >= 100) return 'medium';
    return 'low';
}
