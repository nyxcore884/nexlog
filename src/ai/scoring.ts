
export interface ScoreResult {
    risk: number;        // 0.0 - 1.0
    confidence: number;  // 0.0 - 1.0
    severity: 'low' | 'medium' | 'high' | 'critical';
    factors: string[];   // Explainable AI reasoning
}

export function evaluateMismatch(
    expectedQty: number,
    observedQty: number,
    unitCost: number,
    locationReliability: number, // 0.0 - 1.0 (from location stats)
    hoursSinceLastScan: number
): ScoreResult {
    const delta = Math.abs(expectedQty - observedQty);
    const valueAtRisk = delta * unitCost;
    const factors: string[] = [];
    let risk = 0;

    // 1. Business Impact Logic
    if (valueAtRisk > 10000) {
        risk += 0.6;
        factors.push(`Critical financial exposure ($${valueAtRisk.toFixed(2)})`);
    } else if (valueAtRisk > 1000) {
        risk += 0.3;
        factors.push(`High financial exposure ($${valueAtRisk.toFixed(2)})`);
    }

    // 2. Operational Trust Logic
    if (locationReliability < 0.85) {
        risk += 0.2;
        factors.push("Location reliability is low (<85%)");
    }

    // 3. Data Freshness Logic
    if (hoursSinceLastScan > 168) { // > 1 week
        risk += 0.1;
        factors.push("Inventory data is stale (>7 days)");
    }

    // Normalize
    risk = Math.min(risk, 1.0);

    // Confidence Calculation (Inverse of Ambiguity)
    // If a reliable location reports a massive gap, we are CONFIDENT it's real.
    let confidence = 0.5;
    if (locationReliability > 0.95 && delta > 0) confidence = 0.95;
    else if (locationReliability < 0.6) confidence = 0.4;

    // Severity Mapping
    let severity: ScoreResult['severity'] = 'low';
    if (risk > 0.8) severity = 'critical';
    else if (risk > 0.5) severity = 'high';
    else if (risk > 0.2) severity = 'medium';

    return { risk, confidence, severity, factors };
}
