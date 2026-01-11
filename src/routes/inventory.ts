import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant, user } from "../auth.js";
import { randomUUID } from "crypto";

const router = Router();

// ========================================
// P1.2: Inventory State Engine APIs
// ========================================

/**
 * GET /inventory/current
 * Returns current inventory position by SKU and location
 * Query params: warehouse_id, sku_code?, location_key?, low_confidence?
 */
router.get("/inventory/current", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouse_id, sku_code, location_key, low_confidence } = req.query;

        if (!warehouse_id) {
            return res.json({ ok: false, error: "warehouse_id required" });
        }

        let sql = `
      SELECT io.*, s.name as sku_name, s.uom
      FROM inventory_onhand io
      LEFT JOIN skus s ON io.sku_code = s.sku_code AND io.tenant_id = s.tenant_id
      WHERE io.tenant_id = $1 AND io.warehouse_id = $2
    `;
        const params: any[] = [t, warehouse_id];
        let paramIdx = 3;

        if (sku_code) {
            sql += ` AND io.sku_code = $${paramIdx++}`;
            params.push(sku_code);
        }

        if (location_key) {
            sql += ` AND io.location_key = $${paramIdx++}`;
            params.push(location_key);
        }

        if (low_confidence === "true") {
            sql += ` AND io.confidence < 0.7`;
        }

        sql += ` ORDER BY io.location_key, io.sku_code LIMIT 500`;

        const rows = await q(sql, params);

        // Compute summary stats
        const stats = {
            total_skus: new Set(rows.map((r: any) => r.sku_code)).size,
            total_locations: new Set(rows.map((r: any) => r.location_key)).size,
            low_confidence_count: rows.filter((r: any) => r.confidence < 0.7).length,
            total_qty: rows.reduce((sum: number, r: any) => sum + Number(r.qty || 0), 0)
        };

        res.json({ ok: true, result: { positions: rows, stats } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /inventory/events
 * Record an inventory event (scan, receipt, issue, adjustment, count)
 * This is the core "event sourcing" endpoint
 */
router.post("/inventory/events", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const body = req.body;

        const {
            warehouse_id,
            event_type,
            sku_code,
            location_key,
            qty_delta,
            source,
            source_ref
        } = body;

        if (!warehouse_id || !event_type || !sku_code || !location_key || qty_delta === undefined) {
            return res.json({ ok: false, error: "Missing required fields: warehouse_id, event_type, sku_code, location_key, qty_delta" });
        }

        const eventId = `EVT-${Date.now()}-${randomUUID().slice(0, 8)}`;

        // 1. Insert the event (append-only)
        await q(`
      INSERT INTO inventory_event (event_id, tenant_id, warehouse_id, event_type, sku_code, location_key, qty_delta, source, source_ref, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `, [eventId, t, warehouse_id, event_type, sku_code, location_key, qty_delta, source || 'api', source_ref || null, u]);

        // 2. Update the current position (upsert)
        await q(`
      INSERT INTO inventory_onhand (tenant_id, warehouse_id, sku_code, location_key, qty, confidence, last_event_ts, last_event_id)
      VALUES ($1, $2, $3, $4, $5, 1.0, NOW(), $6)
      ON CONFLICT (tenant_id, warehouse_id, sku_code, location_key)
      DO UPDATE SET 
        qty = inventory_onhand.qty + $5,
        confidence = LEAST(inventory_onhand.confidence + 0.05, 1.0),
        last_event_ts = NOW(),
        last_event_id = $6
    `, [t, warehouse_id, sku_code, location_key, qty_delta, eventId]);

        res.json({ ok: true, result: { event_id: eventId } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /inventory/events
 * Query event history with filters
 */
router.get("/inventory/events", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { warehouse_id, sku_code, location_key, event_type, limit = "100" } = req.query;

        let sql = `
      SELECT * FROM inventory_event
      WHERE tenant_id = $1
    `;
        const params: any[] = [t];
        let paramIdx = 2;

        if (warehouse_id) {
            sql += ` AND warehouse_id = $${paramIdx++}`;
            params.push(warehouse_id);
        }

        if (sku_code) {
            sql += ` AND sku_code = $${paramIdx++}`;
            params.push(sku_code);
        }

        if (location_key) {
            sql += ` AND location_key = $${paramIdx++}`;
            params.push(location_key);
        }

        if (event_type) {
            sql += ` AND event_type = $${paramIdx++}`;
            params.push(event_type);
        }

        sql += ` ORDER BY created_at DESC LIMIT $${paramIdx}`;
        params.push(parseInt(limit as string));

        const rows = await q(sql, params);

        res.json({ ok: true, result: rows });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /inventory/rebuild-state
 * Rebuild current inventory state from events (for recovery/audit)
 */
router.post("/inventory/rebuild-state", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const body = req.body;
        const { warehouse_id } = body;

        if (!warehouse_id) {
            return res.json({ ok: false, error: "warehouse_id required" });
        }

        // Clear current state for this warehouse
        await q(`DELETE FROM inventory_onhand WHERE tenant_id = $1 AND warehouse_id = $2`, [t, warehouse_id]);

        // Rebuild from events
        const rebuildResult = await q(`
      INSERT INTO inventory_onhand (tenant_id, warehouse_id, sku_code, location_key, qty, confidence, last_event_ts, last_event_id)
      SELECT 
        tenant_id,
        warehouse_id,
        sku_code,
        location_key,
        SUM(qty_delta) as qty,
        0.8 as confidence,
        MAX(created_at) as last_event_ts,
        (array_agg(event_id ORDER BY created_at DESC))[1] as last_event_id
      FROM inventory_event
      WHERE tenant_id = $1 AND warehouse_id = $2
      GROUP BY tenant_id, warehouse_id, sku_code, location_key
      ON CONFLICT (tenant_id, warehouse_id, sku_code, location_key)
      DO UPDATE SET 
        qty = EXCLUDED.qty,
        last_event_ts = EXCLUDED.last_event_ts,
        last_event_id = EXCLUDED.last_event_id
    `, [t, warehouse_id]);

        // Count rebuilt positions
        const countResult = await q(`SELECT count(*) as c FROM inventory_onhand WHERE tenant_id = $1 AND warehouse_id = $2`, [t, warehouse_id]);

        res.json({ ok: true, result: { rebuilt_positions: countResult[0]?.c || 0 } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
