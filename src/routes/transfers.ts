import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant, user } from "../auth.js";
import { randomUUID } from "crypto";

const router = Router();

// ========================================
// P2.1: Transfer Order APIs
// ========================================

/**
 * GET /transfers
 * List transfer orders with filters
 */
router.get("/transfers", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { status, origin, destination, limit = "50" } = req.query;

        let sql = `
      SELECT 
        to_order.*,
        ow.name as origin_name,
        dw.name as destination_name,
        (SELECT count(*) FROM transfer_order_line tol WHERE tol.order_id = to_order.order_id) as line_count,
        (SELECT sum(tol.qty_ordered * tol.unit_value) FROM transfer_order_line tol WHERE tol.order_id = to_order.order_id) as total_value
      FROM transfer_order to_order
      LEFT JOIN warehouses ow ON to_order.origin_warehouse_id = ow.warehouse_id
      LEFT JOIN warehouses dw ON to_order.destination_warehouse_id = dw.warehouse_id
      WHERE to_order.tenant_id = $1
    `;
        const params: any[] = [t];
        let paramIdx = 2;

        if (status) {
            sql += ` AND to_order.status = $${paramIdx++}`;
            params.push(status);
        }
        if (origin) {
            sql += ` AND to_order.origin_warehouse_id = $${paramIdx++}`;
            params.push(origin);
        }
        if (destination) {
            sql += ` AND to_order.destination_warehouse_id = $${paramIdx++}`;
            params.push(destination);
        }

        sql += ` ORDER BY to_order.created_at DESC LIMIT $${paramIdx}`;
        params.push(parseInt(limit as string));

        const orders = await q(sql, params);

        // Stats
        const statsResult = await q(`
      SELECT status, count(*)::int as count 
      FROM transfer_order WHERE tenant_id = $1 
      GROUP BY status
    `, [t]);

        res.json({
            ok: true,
            result: {
                orders,
                stats: statsResult.reduce((acc: any, r: any) => { acc[r.status] = r.count; return acc; }, {})
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /transfers/:id
 * Get transfer order detail with lines and shipments
 */
router.get("/transfers/:id", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        const orders = await q(`SELECT * FROM transfer_order WHERE order_id = $1 AND tenant_id = $2`, [id, t]);
        if (!orders.length) {
            return res.json({ ok: false, error: "Transfer order not found" });
        }

        const lines = await q(`
      SELECT tol.*, s.name as sku_name 
      FROM transfer_order_line tol 
      LEFT JOIN skus s ON tol.sku_code = s.sku_code
      WHERE tol.order_id = $1
    `, [id]);

        const shipments = await q(`SELECT * FROM movement_shipment WHERE order_id = $1 ORDER BY created_at DESC`, [id]);

        res.json({ ok: true, result: { order: orders[0], lines, shipments } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /transfers
 * Create a new transfer order
 */
router.post("/transfers", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const body = req.body;

        const {
            origin_warehouse_id,
            destination_warehouse_id,
            erp_ref,
            priority = 'normal',
            expected_ship_date,
            expected_arrive_date,
            notes,
            lines // Array of { sku_code, qty_ordered, unit_value? }
        } = body;

        if (!origin_warehouse_id || !destination_warehouse_id) {
            return res.json({ ok: false, error: "origin_warehouse_id and destination_warehouse_id required" });
        }

        const orderId = `TO-${Date.now()}-${randomUUID().slice(0, 8)}`;

        await q(`
      INSERT INTO transfer_order 
      (order_id, tenant_id, origin_warehouse_id, destination_warehouse_id, erp_ref, priority, 
       expected_ship_date, expected_arrive_date, notes, created_by, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft')
    `, [orderId, t, origin_warehouse_id, destination_warehouse_id, erp_ref, priority,
            expected_ship_date, expected_arrive_date, notes, u]);

        // Insert lines if provided
        if (lines && Array.isArray(lines)) {
            for (const line of lines) {
                const lineId = `TOL-${Date.now()}-${randomUUID().slice(0, 8)}`;
                await q(`
          INSERT INTO transfer_order_line (line_id, order_id, sku_code, qty_ordered, unit_value)
          VALUES ($1, $2, $3, $4, $5)
        `, [lineId, orderId, line.sku_code, line.qty_ordered || 0, line.unit_value || 0]);
            }
        }

        res.json({ ok: true, result: { order_id: orderId, line_count: lines?.length || 0 } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * PUT /transfers/:id/status
 * Update transfer order status
 */
router.put("/transfers/:id/status", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;
        const body = req.body;
        const { status } = body;

        const validStatuses = ['draft', 'confirmed', 'picking', 'shipped', 'in_transit', 'received', 'closed', 'cancelled'];
        if (!validStatuses.includes(status)) {
            return res.json({ ok: false, error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
        }

        await q(`
      UPDATE transfer_order SET status = $1, updated_at = NOW() WHERE order_id = $2 AND tenant_id = $3
    `, [status, id, t]);

        // Update dates based on status
        if (status === 'shipped') {
            await q(`UPDATE transfer_order SET actual_ship_date = NOW() WHERE order_id = $1`, [id]);
        } else if (status === 'received') {
            await q(`UPDATE transfer_order SET actual_arrive_date = NOW() WHERE order_id = $1`, [id]);
        }

        res.json({ ok: true, result: { order_id: id, new_status: status } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ========================================
// P2.1: Shipment APIs
// ========================================

/**
 * GET /shipments
 * List shipments with filters
 */
router.get("/shipments", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { status, order_id, carrier, limit = "50" } = req.query;

        let sql = `
      SELECT 
        ms.*,
        to_order.origin_warehouse_id,
        to_order.destination_warehouse_id,
        ow.name as origin_name,
        dw.name as destination_name,
        (SELECT count(*) FROM movement_package mp WHERE mp.shipment_id = ms.shipment_id) as package_count,
        (SELECT count(*) FROM movement_discrepancy md WHERE md.shipment_id = ms.shipment_id) as discrepancy_count,
        sc.risk_score,
        sc.confidence_score
      FROM movement_shipment ms
      LEFT JOIN transfer_order to_order ON ms.order_id = to_order.order_id
      LEFT JOIN warehouses ow ON to_order.origin_warehouse_id = ow.warehouse_id
      LEFT JOIN warehouses dw ON to_order.destination_warehouse_id = dw.warehouse_id
      LEFT JOIN movement_scores sc ON sc.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1
    `;
        const params: any[] = [t];
        let paramIdx = 2;

        if (status) {
            sql += ` AND ms.status = $${paramIdx++}`;
            params.push(status);
        }
        if (order_id) {
            sql += ` AND ms.order_id = $${paramIdx++}`;
            params.push(order_id);
        }
        if (carrier) {
            sql += ` AND ms.carrier = $${paramIdx++}`;
            params.push(carrier);
        }

        sql += ` ORDER BY ms.created_at DESC LIMIT $${paramIdx}`;
        params.push(parseInt(limit as string));

        const shipments = await q(sql, params);

        res.json({ ok: true, result: shipments });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * GET /shipments/:id
 * Get shipment detail with packages and timeline
 */
router.get("/shipments/:id", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        const shipments = await q(`SELECT * FROM movement_shipment WHERE shipment_id = $1 AND tenant_id = $2`, [id, t]);
        if (!shipments.length) {
            return res.json({ ok: false, error: "Shipment not found" });
        }

        const packages = await q(`SELECT * FROM movement_package WHERE shipment_id = $1`, [id]);
        const events = await q(`SELECT * FROM movement_event WHERE shipment_id = $1 ORDER BY created_at ASC`, [id]);
        const discrepancies = await q(`SELECT * FROM movement_discrepancy WHERE shipment_id = $1`, [id]);
        const scores = await q(`SELECT * FROM movement_scores WHERE shipment_id = $1 ORDER BY scored_at DESC LIMIT 1`, [id]);

        // Get order info if exists
        let order = null;
        if (shipments[0].order_id) {
            const orders = await q(`SELECT * FROM transfer_order WHERE order_id = $1`, [shipments[0].order_id]);
            order = orders[0] || null;
        }

        res.json({
            ok: true,
            result: {
                shipment: shipments[0],
                order,
                packages,
                timeline: events,
                discrepancies,
                scores: scores[0] || null
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /shipments
 * Create a new shipment for a transfer order
 */
router.post("/shipments", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const body = req.body;

        const {
            order_id,
            carrier,
            carrier_ref,
            vehicle_ref,
            driver_name,
            seal_number,
            eta,
            packages // Optional: Array of { package_type, package_ref, weight, contents: [{sku_code, qty}] }
        } = body;

        const shipmentId = `SHP-${Date.now()}-${randomUUID().slice(0, 8)}`;

        await q(`
      INSERT INTO movement_shipment 
      (shipment_id, tenant_id, order_id, carrier, carrier_ref, vehicle_ref, driver_name, seal_number, eta, status, total_packages)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'loading', $10)
    `, [shipmentId, t, order_id, carrier, carrier_ref, vehicle_ref, driver_name, seal_number, eta, packages?.length || 0]);

        // Insert packages if provided
        if (packages && Array.isArray(packages)) {
            for (const pkg of packages) {
                const packageId = `PKG-${Date.now()}-${randomUUID().slice(0, 8)}`;
                await q(`
          INSERT INTO movement_package (package_id, shipment_id, package_type, package_ref, weight, contents, status)
          VALUES ($1, $2, $3, $4, $5, $6, 'created')
        `, [packageId, shipmentId, pkg.package_type || 'pallet', pkg.package_ref, pkg.weight,
                    pkg.contents ? JSON.stringify(pkg.contents) : '[]']);
            }
        }

        // Create initial event
        await createMovementEvent(t, shipmentId, null, 'created', 'Shipment created', null);

        res.json({ ok: true, result: { shipment_id: shipmentId, package_count: packages?.length || 0 } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /shipments/:id/events
 * Record a movement event
 */
router.post("/shipments/:id/events", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const u = user(req);
        const { id } = req.params;
        const body = req.body;

        const { event_type, package_id, location, notes, evidence_ids, geo_lat, geo_lng } = body;

        const validEvents = ['pick', 'load', 'seal', 'depart', 'checkpoint', 'gps_ping', 'arrive', 'unseal', 'unload', 'verify', 'receive', 'exception'];
        if (!validEvents.includes(event_type)) {
            return res.json({ ok: false, error: `Invalid event_type. Must be one of: ${validEvents.join(', ')}` });
        }

        const eventId = await createMovementEvent(t, id, package_id, event_type, notes, u, location, evidence_ids, geo_lat, geo_lng);

        // Update shipment status based on event
        const statusMap: Record<string, string> = {
            'depart': 'departed',
            'arrive': 'arrived',
            'receive': 'completed'
        };

        if (statusMap[event_type]) {
            await q(`UPDATE movement_shipment SET status = $1 WHERE shipment_id = $2`, [statusMap[event_type], id]);

            if (event_type === 'depart') {
                await q(`UPDATE movement_shipment SET departed_at = NOW(), status = 'in_transit' WHERE shipment_id = $1`, [id]);
            } else if (event_type === 'arrive') {
                await q(`UPDATE movement_shipment SET arrived_at = NOW(), status = 'receiving' WHERE shipment_id = $1`, [id]);
            } else if (event_type === 'receive') {
                await q(`UPDATE movement_shipment SET completed_at = NOW() WHERE shipment_id = $1`, [id]);
            }
        }

        res.json({ ok: true, result: { event_id: eventId, shipment_id: id, event_type } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// Helper function
async function createMovementEvent(
    tenantId: string,
    shipmentId: string,
    packageId: string | null,
    eventType: string,
    notes: string | null,
    operator: string | null,
    location?: string,
    evidenceIds?: string[],
    geoLat?: number,
    geoLng?: number
): Promise<string> {
    const eventId = `EVT-${Date.now()}-${randomUUID().slice(0, 8)}`;

    await q(`
    INSERT INTO movement_event 
    (event_id, tenant_id, shipment_id, package_id, event_type, location, operator, notes, evidence_ids, geo_lat, geo_lng)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
  `, [eventId, tenantId, shipmentId, packageId, eventType, location, operator, notes,
        evidenceIds ? JSON.stringify(evidenceIds) : '[]', geoLat, geoLng]);

    return eventId;
}

export default router;
