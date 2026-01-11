import { randomUUID } from "crypto";

type Severity = "low" | "medium" | "high" | "critical";

export function severityFromDelta(delta: number): Severity {
    const a = Math.abs(delta);
    if (a >= 20) return "critical";
    if (a >= 10) return "high";
    if (a >= 5) return "medium";
    return "low";
}

export function clamp(n: number, min: number, max: number) {
    return Math.max(min, Math.min(max, n));
}

// Noise model: depends on speed/light/occlusion
export function simulateObservedQty(trueQty: number, speed: number, light: number) {
    const baseMiss = 0.03; // 3% base miss
    const speedPenalty = clamp((speed - 1) * 0.04, 0, 0.15);
    const lightPenalty = clamp((0.6 - light) * 0.25, 0, 0.25);
    const missProb = clamp(baseMiss + speedPenalty + lightPenalty, 0.02, 0.30);

    // random miss reduces qty
    const miss = Math.random() < missProb ? Math.ceil(Math.random() * 2) : 0;

    // occasional overcount
    const overProb = clamp(0.02 + (1 - light) * 0.05, 0.02, 0.12);
    const over = Math.random() < overProb ? Math.ceil(Math.random() * 1) : 0;

    const observed = Math.max(0, trueQty - miss + over);

    // confidence higher when light good and speed low
    const conf = clamp(0.65 + light * 0.35 - speedPenalty * 0.8, 0.4, 0.99);

    return { observed, confidence: Number(conf.toFixed(2)) };
}

export function id(prefix: string) {
    return `${prefix}_${randomUUID().slice(0, 8)}`;
}
