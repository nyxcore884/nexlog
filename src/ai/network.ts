
import { q } from "../db.js";

export interface RouteRisk {
    score: number;
    factors: string[];
}

export async function evaluateRouteRisk(
    origin: string,
    destination: string,
    totalValue: number,
    carrier: string
): Promise<RouteRisk> {
    let score = 0;
    const factors: string[] = [];
    const routeKey = `${origin}->${destination}`;

    // 1. Real Route History (Data-Driven Risk)
    // We check the 'route_metrics' table for past performance
    const metricsResult = await q(
        `SELECT sum(shipment_count) as count, 
                sum(discrepancy_count) as disc, 
                sum(late_count) as late 
         FROM route_metrics 
         WHERE route_key = $1 AND carrier = $2`,
        [routeKey, carrier]
    );

    const m = metricsResult[0] || { count: 0, disc: 0, late: 0 };
    const count = Number(m.count);

    if (count > 0) {
        const discRate = Number(m.disc) / count;
        const lateRate = Number(m.late) / count;

        if (discRate > 0.05) { // >5% items missing/damaged
            score += 0.4;
            factors.push(`High discrepancy rate (${(discRate * 100).toFixed(0)}%) on this route`);
        }
        if (lateRate > 0.15) { // >15% late
            score += 0.2;
            factors.push(`Carrier often late (${(lateRate * 100).toFixed(0)}%) on this route`);
        }
        // Reward good behavior
        if (discRate === 0 && lateRate < 0.05 && count > 10) {
            score -= 0.1;
            factors.push("Carrier has excellent track record");
        }
    } else {
        // Unknown route/carrier combination
        if (totalValue > 20000) {
            score += 0.1;
            factors.push("New route for carrier (unknown risk)");
        }
    }

    // 2. Value Threshold
    if (totalValue > 50000) {
        score += 0.3;
        factors.push("Cargo value exceeds security threshold ($50k)");
    }

    // 3. Carrier Trust
    if (carrier === 'Spot_Market') {
        score += 0.2;
        factors.push("Unverified spot market carrier");
    }

    return {
        score: Math.max(0, Math.min(score, 1.0)),
        factors
    };
}
