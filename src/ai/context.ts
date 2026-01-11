
import { db } from '../db.js';

export async function gatherWarehouseState(warehouseId: string) {
  // 1. Pulse Check (Aggregates)
  const stats = await db.query(
    `SELECT 
       count(*) filter (where status = 'open') as open_mismatches,
       count(*) filter (where severity = 'critical') as critical_alerts,
       coalesce(avg(confidence_score), 0) as system_confidence
     FROM mismatch_case 
     WHERE warehouse_id = $1`,
    [warehouseId]
  );

  // 2. Hotspot Detection (Spatial Awareness)
  const hotspots = await db.query(
    `SELECT mi.location_key, count(*) as count 
     FROM mismatch_item mi
     JOIN mismatch_case mc ON mi.case_id = mc.case_id
     WHERE mc.warehouse_id = $1 AND mc.status = 'open'
     GROUP BY mi.location_key 
     ORDER BY count DESC LIMIT 3`,
    [warehouseId]
  );

  // 3. Recent Activity (Temporal Awareness)
  const recentActivity = await db.query(
    `SELECT action, actor_role, ts 
     FROM audit_log 
     WHERE tenant_id = 'demo' -- adjust based on tenant logic
     ORDER BY ts DESC LIMIT 3`
  );

  // 4. Recent Documents (Invoices/Waybills) for Context
  const recentDocs = await db.query(
    `SELECT filename, summary, extracted_data 
     FROM documents 
     WHERE tenant_id = 'demo'
     ORDER BY uploaded_at DESC LIMIT 3`
  );

  return {
    stats: stats.rows[0] || { open_mismatches: 0, critical_alerts: 0, system_confidence: 0 },
    hotspots: hotspots.rows,
    recent_activity: recentActivity.rows,
    recent_documents: recentDocs.rows,
    timestamp: new Date().toISOString()
  };
}
