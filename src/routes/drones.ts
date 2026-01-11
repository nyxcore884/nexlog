import { Router } from "express";
import { q } from "../db.js";

const router = Router();

// POST /api/drones/telemetry - Hardware Layer Ingest
// Receives MAVLink packets converted to JSON from Gateway
router.post("/telemetry", async (req: any, res: any) => {
    try {
        // No Auth required for Hardware Bridge (IP Whitelist usually)
        // For demo: verify API key if provided
        const { drone_id, lat, lon, alt, battery, heading, status } = req.body;
        const t = req.headers['x-tenant-id'] || 'demo';

        if (!drone_id) return res.status(400).json({ error: "Missing drone_id" });

        // Update live drone state
        await q(
            `UPDATE drones SET 
                battery_pct = $1, 
                status = $2, 
                pos_x = $3, 
                pos_y = $4,
                last_heartbeat = NOW()
             WHERE tenant_id = $5 AND drone_id = $6`,
            [battery, status, lat, lon, t, drone_id]
        );

        // Log trail (optional sample)
        // await q(...)

        return res.json({ ok: true, command: "CONTINUE_MISSION" });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
