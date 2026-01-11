import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";
import { randomUUID } from "crypto";

const router = Router();

// ========================================
// P2.4: Control Tower APIs
// ========================================

/**
 * GET /control-tower
 * Live queue of at-risk shipments for operations
 */
router.get("/control-tower", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { limit = "50" } = req.query;

    // Get active shipments with risk scores
    const shipments = await q(`
      SELECT 
        ms.*,
        to_order.origin_warehouse_id,
        to_order.destination_warehouse_id,
        ow.name as origin_name,
        dw.name as destination_name,
        COALESCE(sc.risk_score, 0.5) as risk_score,
        COALESCE(sc.confidence_score, 0.5) as confidence_score,
        COALESCE(sc.sla_risk_score, 0) as sla_risk_score,
        sc.recommended_action,
        sc.top_risk_factors,
        (SELECT count(*) FROM movement_package mp WHERE mp.shipment_id = ms.shipment_id) as package_count,
        (SELECT count(*) FROM movement_discrepancy md WHERE md.shipment_id = ms.shipment_id AND md.status = 'open') as open_discrepancies,
        (SELECT max(me.created_at) FROM movement_event me WHERE me.shipment_id = ms.shipment_id) as last_event_at,
        (SELECT me.event_type FROM movement_event me WHERE me.shipment_id = ms.shipment_id ORDER BY created_at DESC LIMIT 1) as last_event_type,
        CASE 
          WHEN ms.eta IS NOT NULL AND ms.eta < NOW() AND ms.status NOT IN ('completed', 'receiving') THEN true
          ELSE false
        END as is_late,
        CASE
          WHEN ms.eta IS NOT NULL THEN EXTRACT(EPOCH FROM (ms.eta - NOW())) / 3600
          ELSE null
        END as hours_to_eta
      FROM movement_shipment ms
      LEFT JOIN transfer_order to_order ON ms.order_id = to_order.order_id
      LEFT JOIN warehouses ow ON to_order.origin_warehouse_id = ow.warehouse_id
      LEFT JOIN warehouses dw ON to_order.destination_warehouse_id = dw.warehouse_id
      LEFT JOIN movement_scores sc ON sc.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1 
        AND ms.status NOT IN ('completed', 'cancelled')
      ORDER BY 
        COALESCE(sc.risk_score, 0.5) DESC,
        ms.eta ASC NULLS LAST
      LIMIT $2
    `, [t, parseInt(limit as string)]);

    // Summary stats
    const stats = await q(`
      SELECT 
        count(*) FILTER (WHERE status IN ('loading', 'departed', 'in_transit', 'arrived', 'receiving')) as active_shipments,
        count(*) FILTER (WHERE status = 'in_transit') as in_transit,
        count(*) FILTER (WHERE eta < NOW() AND status NOT IN ('completed', 'receiving')) as late,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM movement_scores sc WHERE sc.shipment_id = ms.shipment_id AND sc.risk_score > 0.7
        )) as high_risk
      FROM movement_shipment ms
      WHERE tenant_id = $1 AND status NOT IN ('completed', 'cancelled')
    `, [t]);

    res.json({
      ok: true,
      result: {
        shipments: shipments.map((s: any) => ({
          ...s,
          hours_to_eta: s.hours_to_eta ? Number(s.hours_to_eta) : null,
          priority_score: calculatePriorityScore(s)
        })),
        stats: stats[0] || { active_shipments: 0, in_transit: 0, late: 0, high_risk: 0 }
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * GET /control-tower/alerts
 * Get actionable alerts
 */
router.get("/control-tower/alerts", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);

    const alerts: any[] = [];

    // Late shipments
    const lateShipments = await q(`
      SELECT shipment_id, carrier, eta, 
        EXTRACT(EPOCH FROM (NOW() - eta)) / 3600 as hours_late
      FROM movement_shipment 
      WHERE tenant_id = $1 
        AND eta < NOW() 
        AND status NOT IN ('completed', 'receiving', 'cancelled')
      ORDER BY eta ASC
      LIMIT 10
    `, [t]);

    for (const s of lateShipments) {
      alerts.push({
        type: 'late_shipment',
        severity: s.hours_late > 24 ? 'critical' : s.hours_late > 4 ? 'high' : 'medium',
        entity_id: s.shipment_id,
        message: `Shipment ${s.shipment_id} is ${Math.round(s.hours_late)}h late`,
        action: 'contact_carrier',
        created_at: new Date()
      });
    }

    // High risk shipments
    const highRisk = await q(`
      SELECT ms.shipment_id, sc.risk_score, sc.recommended_action
      FROM movement_shipment ms
      JOIN movement_scores sc ON sc.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1 
        AND sc.risk_score > 0.7
        AND ms.status NOT IN ('completed', 'cancelled')
      ORDER BY sc.risk_score DESC
      LIMIT 10
    `, [t]);

    for (const s of highRisk) {
      alerts.push({
        type: 'high_risk',
        severity: s.risk_score > 0.9 ? 'critical' : 'high',
        entity_id: s.shipment_id,
        message: `Shipment ${s.shipment_id} has high risk score (${(s.risk_score * 100).toFixed(0)}%)`,
        action: s.recommended_action || 'review',
        created_at: new Date()
      });
    }

    // Open discrepancies
    const discrepancies = await q(`
      SELECT md.discrepancy_id, md.shipment_id, md.discrepancy_type, md.financial_exposure
      FROM movement_discrepancy md
      JOIN movement_shipment ms ON md.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1 AND md.status = 'open'
      ORDER BY md.financial_exposure DESC NULLS LAST
      LIMIT 10
    `, [t]);

    for (const d of discrepancies) {
      alerts.push({
        type: 'discrepancy',
        severity: d.financial_exposure > 1000 ? 'high' : 'medium',
        entity_id: d.discrepancy_id,
        message: `${d.discrepancy_type} on shipment ${d.shipment_id}`,
        action: 'investigate',
        created_at: new Date()
      });
    }

    // Sort by severity
    const severityOrder: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    alerts.sort((a, b) => (severityOrder[a.severity] || 4) - (severityOrder[b.severity] || 4));

    res.json({ ok: true, result: alerts });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ========================================
// P2.2: Movement Reconciliation APIs
// ========================================

/**
 * POST /shipments/:id/reconcile
 * Reconcile shipment on arrival (compare sent vs received)
 */
router.post("/shipments/:id/reconcile", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { id } = req.params;
    const body = req.body;

    const { received_items } = body; // Array of { sku_code, qty_received, package_id? }

    if (!received_items || !Array.isArray(received_items)) {
      return res.json({ ok: false, error: "received_items array required" });
    }

    // Get expected items from packages
    const packages = await q(`SELECT * FROM movement_package WHERE shipment_id = $1`, [id]);

    const expectedByPkg: Record<string, Record<string, number>> = {};
    const expectedTotal: Record<string, number> = {};

    for (const pkg of packages) {
      const contents = pkg.contents || [];
      expectedByPkg[pkg.package_id] = {};
      for (const item of contents) {
        expectedByPkg[pkg.package_id][item.sku_code] = (expectedByPkg[pkg.package_id][item.sku_code] || 0) + (item.qty || 0);
        expectedTotal[item.sku_code] = (expectedTotal[item.sku_code] || 0) + (item.qty || 0);
      }
    }

    // Aggregate received
    const receivedTotal: Record<string, number> = {};
    for (const item of received_items) {
      receivedTotal[item.sku_code] = (receivedTotal[item.sku_code] || 0) + (item.qty_received || 0);
    }

    // Find discrepancies
    const discrepancies: any[] = [];
    const allSkus = new Set([...Object.keys(expectedTotal), ...Object.keys(receivedTotal)]);

    for (const sku of allSkus) {
      const expected = expectedTotal[sku] || 0;
      const received = receivedTotal[sku] || 0;
      const delta = received - expected;

      if (delta !== 0) {
        const discType = delta < 0 ? 'short' : 'over';
        const severity = Math.abs(delta) > 10 ? 'high' : Math.abs(delta) > 3 ? 'medium' : 'low';

        const discId = `DISC-${Date.now()}-${randomUUID().slice(0, 8)}`;

        await q(`
          INSERT INTO movement_discrepancy 
          (discrepancy_id, tenant_id, shipment_id, discrepancy_type, sku_code, expected_qty, received_qty, delta, severity, status)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open')
        `, [discId, t, id, discType, sku, expected, received, delta, severity]);

        discrepancies.push({
          discrepancy_id: discId,
          sku_code: sku,
          expected: expected,
          received: received,
          delta: delta,
          type: discType,
          severity: severity
        });
      }
    }

    // Update shipment status
    if (discrepancies.length === 0) {
      await q(`UPDATE movement_shipment SET status = 'completed', completed_at = NOW() WHERE shipment_id = $1`, [id]);
    } else {
      await q(`UPDATE movement_shipment SET status = 'exception' WHERE shipment_id = $1`, [id]);
    }

    res.json({
      ok: true,
      result: {
        shipment_id: id,
        expected_items: Object.keys(expectedTotal).length,
        received_items: received_items.length,
        discrepancy_count: discrepancies.length,
        discrepancies
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * GET /discrepancies
 * List movement discrepancies
 */
router.get("/discrepancies", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { status, severity, shipment_id, limit = "50" } = req.query;

    let sql = `
      SELECT md.*, ms.carrier, to_order.origin_warehouse_id, to_order.destination_warehouse_id
      FROM movement_discrepancy md
      JOIN movement_shipment ms ON md.shipment_id = ms.shipment_id
      LEFT JOIN transfer_order to_order ON ms.order_id = to_order.order_id
      WHERE ms.tenant_id = $1
    `;
    const params: any[] = [t];
    let paramIdx = 2;

    if (status) {
      sql += ` AND md.status = $${paramIdx++}`;
      params.push(status);
    }
    if (severity) {
      sql += ` AND md.severity = $${paramIdx++}`;
      params.push(severity);
    }
    if (shipment_id) {
      sql += ` AND md.shipment_id = $${paramIdx++}`;
      params.push(shipment_id);
    }

    sql += ` ORDER BY md.created_at DESC LIMIT $${paramIdx}`;
    params.push(parseInt(limit as string));

    const discrepancies = await q(sql, params);

    // Stats
    const stats = await q(`
      SELECT 
        count(*) FILTER (WHERE md.status = 'open') as open_count,
        count(*) FILTER (WHERE md.severity IN ('high', 'critical')) as high_severity,
        sum(abs(md.delta)) as total_variance,
        sum(md.financial_exposure) as total_exposure
      FROM movement_discrepancy md
      JOIN movement_shipment ms ON md.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1
    `, [t]);

    res.json({ ok: true, result: { discrepancies, stats: stats[0] } });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ========================================
// P2.6: Route Analytics APIs
// ========================================

/**
 * GET /routes/health
 * Route performance leaderboard
 */
router.get("/routes/health", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { period_days = "30" } = req.query;

    const routes = await q(`
      SELECT 
        route_key,
        origin_warehouse_id,
        destination_warehouse_id,
        carrier,
        sum(shipment_count) as total_shipments,
        sum(on_time_count) as total_on_time,
        sum(late_count) as total_late,
        CASE WHEN sum(shipment_count) > 0 
          THEN sum(on_time_count)::numeric / sum(shipment_count) 
          ELSE 0 
        END as on_time_rate,
        sum(discrepancy_count) as total_discrepancies,
        sum(loss_value) as total_loss_value,
        CASE WHEN sum(shipment_count) > 0 
          THEN sum(discrepancy_count)::numeric / sum(shipment_count) 
          ELSE 0 
        END as discrepancy_rate,
        avg(avg_transit_hours) as avg_transit_hours
      FROM route_metrics
      WHERE tenant_id = $1 AND period >= NOW() - ($2 || ' days')::interval
      GROUP BY route_key, origin_warehouse_id, destination_warehouse_id, carrier
      ORDER BY total_shipments DESC
    `, [t, period_days]);

    res.json({ ok: true, result: routes });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /routes/compute-metrics
 * Compute route metrics for a period (batch job)
 */
router.post("/routes/compute-metrics", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const body = req.body;
    const { period } = body; // Date string, defaults to today

    const targetDate = period || new Date().toISOString().split('T')[0];

    // Get completed shipments for the period
    const shipments = await q(`
      SELECT 
        ms.*,
        to_order.origin_warehouse_id,
        to_order.destination_warehouse_id,
        to_order.origin_warehouse_id || '->' || to_order.destination_warehouse_id as route_key,
        (SELECT count(*) FROM movement_discrepancy md WHERE md.shipment_id = ms.shipment_id) as disc_count,
        (SELECT sum(abs(delta)) FROM movement_discrepancy md WHERE md.shipment_id = ms.shipment_id) as loss_qty,
        CASE WHEN ms.arrived_at <= ms.eta THEN 1 ELSE 0 END as on_time
      FROM movement_shipment ms
      JOIN transfer_order to_order ON ms.order_id = to_order.order_id
      WHERE ms.tenant_id = $1 
        AND ms.completed_at::date = $2
        AND ms.status = 'completed'
    `, [t, targetDate]);

    // Aggregate by route-carrier
    const routeStats: Record<string, any> = {};

    for (const s of shipments) {
      const key = `${s.route_key}|${s.carrier || 'unknown'}`;
      if (!routeStats[key]) {
        routeStats[key] = {
          route_key: s.route_key,
          origin_warehouse_id: s.origin_warehouse_id,
          destination_warehouse_id: s.destination_warehouse_id,
          carrier: s.carrier,
          shipment_count: 0,
          on_time_count: 0,
          late_count: 0,
          discrepancy_count: 0,
          loss_qty: 0,
          transit_hours: []
        };
      }

      routeStats[key].shipment_count++;
      if (s.on_time) routeStats[key].on_time_count++;
      else routeStats[key].late_count++;
      routeStats[key].discrepancy_count += s.disc_count || 0;
      routeStats[key].loss_qty += s.loss_qty || 0;

      if (s.departed_at && s.arrived_at) {
        const hours = (new Date(s.arrived_at).getTime() - new Date(s.departed_at).getTime()) / 3600000;
        routeStats[key].transit_hours.push(hours);
      }
    }

    // Insert/update route metrics
    for (const key of Object.keys(routeStats)) {
      const r = routeStats[key];
      const metricId = `RM-${Date.now()}-${randomUUID().slice(0, 8)}`;
      const avgTransit = r.transit_hours.length > 0
        ? r.transit_hours.reduce((a: number, b: number) => a + b, 0) / r.transit_hours.length
        : null;
      const onTimeRate = r.shipment_count > 0 ? r.on_time_count / r.shipment_count : null;

      await q(`
        INSERT INTO route_metrics 
        (metric_id, tenant_id, route_key, origin_warehouse_id, destination_warehouse_id, carrier, period,
         shipment_count, on_time_count, late_count, on_time_rate, discrepancy_count, loss_qty, avg_transit_hours)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (tenant_id, route_key, carrier, period) 
        DO UPDATE SET 
          shipment_count = EXCLUDED.shipment_count,
          on_time_count = EXCLUDED.on_time_count,
          late_count = EXCLUDED.late_count,
          on_time_rate = EXCLUDED.on_time_rate,
          discrepancy_count = EXCLUDED.discrepancy_count,
          loss_qty = EXCLUDED.loss_qty,
          avg_transit_hours = EXCLUDED.avg_transit_hours
      `, [metricId, t, r.route_key, r.origin_warehouse_id, r.destination_warehouse_id,
        r.carrier, targetDate, r.shipment_count, r.on_time_count, r.late_count,
        onTimeRate, r.discrepancy_count, r.loss_qty, avgTransit]);
    }

    res.json({
      ok: true,
      result: {
        period: targetDate,
        routes_computed: Object.keys(routeStats).length,
        shipments_processed: shipments.length
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ========================================
// Control Tower ACTION Endpoints
// ========================================

/**
 * POST /control-tower/contact-carrier
 * Contact carrier about a late or at-risk shipment
 */
router.post("/control-tower/contact-carrier", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { shipment_id, reason } = req.body;

    if (!shipment_id) {
      return res.json({ ok: false, error: "shipment_id required" });
    }

    // Log the action
    await q(
      `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
             VALUES ($1, 'system', 'operator', 'contact_carrier', 'shipment', $2, $3::jsonb)`,
      [t, shipment_id, JSON.stringify({ reason, contacted_at: new Date().toISOString() })]
    );

    // Add a movement event
    const eventId = `EVT-${Date.now()}-${randomUUID().slice(0, 8)}`;
    await q(
      `INSERT INTO movement_event (event_id, tenant_id, shipment_id, event_type, event_data, created_at)
             VALUES ($1, $2, $3, 'carrier_contacted', $4::jsonb, NOW())`,
      [eventId, t, shipment_id, JSON.stringify({ reason })]
    );

    res.json({
      ok: true,
      result: {
        message: `Carrier contact logged for ${shipment_id}`,
        event_id: eventId
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /control-tower/escalate
 * Escalate a high-risk shipment to supervisor
 */
router.post("/control-tower/escalate", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { shipment_id, severity, reason } = req.body;

    if (!shipment_id) {
      return res.json({ ok: false, error: "shipment_id required" });
    }

    // Log escalation
    await q(
      `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
             VALUES ($1, 'system', 'operator', 'escalate', 'shipment', $2, $3::jsonb)`,
      [t, shipment_id, JSON.stringify({ severity, reason, escalated_at: new Date().toISOString() })]
    );

    // Add escalation event
    const eventId = `EVT-${Date.now()}-${randomUUID().slice(0, 8)}`;
    await q(
      `INSERT INTO movement_event (event_id, tenant_id, shipment_id, event_type, event_data, created_at)
             VALUES ($1, $2, $3, 'escalated', $4::jsonb, NOW())`,
      [eventId, t, shipment_id, JSON.stringify({ severity, reason })]
    );

    res.json({
      ok: true,
      result: {
        message: `Shipment ${shipment_id} escalated to supervisors`,
        event_id: eventId
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /control-tower/shipment/:id/action
 * Quick actions on a shipment: mark_received, flag_issue, request_update
 */
router.post("/control-tower/shipment/:id/action", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { id } = req.params;
    const { action } = req.body;

    if (!action) {
      return res.json({ ok: false, error: "action required" });
    }

    const eventId = `EVT-${Date.now()}-${randomUUID().slice(0, 8)}`;

    if (action === 'mark_received') {
      // Update shipment status
      await q(`UPDATE movement_shipment SET status = 'receiving', arrived_at = NOW() WHERE shipment_id = $1 AND tenant_id = $2`, [id, t]);

      await q(
        `INSERT INTO movement_event (event_id, tenant_id, shipment_id, event_type, created_at)
                 VALUES ($1, $2, $3, 'arrived', NOW())`,
        [eventId, t, id]
      );
    } else if (action === 'flag_issue') {
      await q(`UPDATE movement_shipment SET status = 'exception' WHERE shipment_id = $1 AND tenant_id = $2`, [id, t]);

      await q(
        `INSERT INTO movement_event (event_id, tenant_id, shipment_id, event_type, event_data, created_at)
                 VALUES ($1, $2, $3, 'issue_flagged', $4::jsonb, NOW())`,
        [eventId, t, id, JSON.stringify({ flagged_by: 'operator' })]
      );
    } else if (action === 'request_update') {
      await q(
        `INSERT INTO movement_event (event_id, tenant_id, shipment_id, event_type, event_data, created_at)
                 VALUES ($1, $2, $3, 'update_requested', $4::jsonb, NOW())`,
        [eventId, t, id, JSON.stringify({ requested_at: new Date().toISOString() })]
      );
    }

    // Audit log
    await q(
      `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
             VALUES ($1, 'system', 'operator', $2, 'shipment', $3, $4::jsonb)`,
      [t, action, id, JSON.stringify({ performed_at: new Date().toISOString() })]
    );

    res.json({
      ok: true,
      result: {
        shipment_id: id,
        action,
        event_id: eventId
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /documents/upload
 * Handle document upload for shipments
 */
router.post("/documents/upload", async (req: any, res: any) => {
  try {
    assertIntranet(req);
    const t = tenant(req);
    const { filename, shipment_id, file_size, mime_type } = req.body;

    if (!filename) {
      return res.json({ ok: false, error: "filename required" });
    }

    const docId = `DOC-${Date.now()}-${randomUUID().slice(0, 8)}`;

    // Insert document record
    await q(
      `INSERT INTO documents (document_id, tenant_id, filename, file_size, mime_type, entity_type, entity_id, uploaded_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
             ON CONFLICT DO NOTHING`,
      [docId, t, filename, file_size || 0, mime_type || 'application/octet-stream', 'shipment', shipment_id || null]
    );

    // Log
    await q(
      `INSERT INTO audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
             VALUES ($1, 'system', 'operator', 'document_upload', 'document', $2, $3::jsonb)`,
      [t, docId, JSON.stringify({ filename, shipment_id })]
    );

    res.json({
      ok: true,
      result: {
        document_id: docId,
        filename,
        message: `Document "${filename}" uploaded successfully`
      }
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;

// Helper: Calculate priority score for control tower sorting
function calculatePriorityScore(shipment: any): number {
  let score = 0;

  // Risk score weight
  score += (shipment.risk_score || 0.5) * 30;

  // Late penalty
  if (shipment.is_late) score += 40;

  // SLA risk
  if (shipment.hours_to_eta !== null && shipment.hours_to_eta < 2) score += 20;

  // Discrepancies
  score += (shipment.open_discrepancies || 0) * 10;

  return Math.min(100, score);
}
