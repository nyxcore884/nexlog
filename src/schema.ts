
// lib/nyxinv-backend/src/schema.ts

// ==========================================
// 1. CORE TYPES & ENUMS
// ==========================================

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type MismatchStatus = 'open' | 'pending_approval' | 'approved' | 'rejected' | 'resolved';
export type TransferStatus = 'draft' | 'planned' | 'in_transit' | 'received' | 'cancelled';
export type ProposalStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'posted_to_erp' | 'failed';

// ==========================================
// 2. AI & INTELLIGENCE TABLES
// ==========================================

export interface MismatchCase {
  case_id: string;
  tenant_id: string;
  warehouse_id: string; // Matches 'facility_id' in logic
  status: MismatchStatus;
  severity: Severity;
  case_type?: string; // e.g. 'shortage', 'overage'
  financial_exposure: number; // db: numeric
  confidence_score: number;   // db: numeric (0.0 - 1.0)
  classification?: string;
  detection_source?: string;
  created_at: Date;
  resolved_at?: Date;
  resolved_by?: string;
  resolution_notes?: string;
}

export interface MismatchItem {
  item_id: string;
  case_id: string;
  sku_code: string;
  location_key: string;
  expected_qty: number;
  observed_qty: number;
  delta: number;
  unit_value: number;
  line_exposure: number;
  evidence_ids: string[]; // db: jsonb array of asset_ids
}

export interface AiLearningLog {
  log_id: number;
  tenant_id: string;
  input_features: Record<string, any>; // The input vector
  ai_prediction: Record<string, any>;  // What the model said
  human_outcome: string;               // 'approved', 'rejected'
  feedback_notes?: string;
  created_at: Date;
}

export interface MovementScore {
  score_id: string;
  shipment_id: string;
  confidence_score: number;
  risk_score: number;
  anomaly_score: number;
  sla_risk_score: number;
  top_risk_factors: string[]; // db: jsonb
  recommended_action?: string;
  explanation?: string;
  model_version: string;
  scored_at: Date;
}

// ==========================================
// 3. NETWORK & TRANSFERS (Phase 2)
// ==========================================

export interface TransferOrder {
  order_id: string;
  tenant_id: string;
  origin_warehouse_id: string;
  destination_warehouse_id: string;
  erp_ref?: string;
  status: TransferStatus;
  priority: string;
  total_value?: number; // Calculated, not in table directly but useful
  expected_ship_date?: Date;
  actual_ship_date?: Date;
  created_at: Date;
}

export interface TransferOrderLine {
  line_id: string;
  order_id: string;
  sku_code: string;
  qty_ordered: number;
  qty_picked: number;
  qty_shipped: number;
  qty_received: number;
  unit_value: number;
}

export interface RouteMetrics {
  metric_id: string;
  tenant_id: string;
  route_key: string; // e.g. "GORI-TBS"
  origin_warehouse_id: string;
  destination_warehouse_id: string;
  carrier: string;
  period: Date;
  loss_rate: number;       // The key AI feature
  avg_transit_hours: number;
  discrepancy_count: number;
  shipment_count: number;
}

// ==========================================
// 4. GOVERNANCE & APPROVALS
// ==========================================

export interface AdjustmentProposal {
  proposal_id: string;
  tenant_id: string;
  warehouse_id: string;
  status: ProposalStatus;
  doc_type: string;
  payload: {
    sku: string;
    delta: number;
    location: string;
    reason?: string;
    ai_risk?: number;
  }; // Typed JSONB
  created_by?: string;
  created_at: Date;
  erp_doc_id?: string;
}

// ==========================================
// 5. CORE MASTER DATA
// ==========================================

export interface Sku {
  tenant_id: string;
  sku_code: string;
  name: string;
  uom: string;
  standard_cost: number;
}

export interface Warehouse {
  warehouse_id: string;
  tenant_id: string;
  code: string;
  name: string;
  location?: string;
}

export interface Location {
  location_key: string;
  warehouse_id: string;
  aisle: string;
  rack: string;
  level: string;
  slot: string;
}

// ==========================================
// 6. HELPER FOR DB RESULTS
// ==========================================

/**
 * Use this to type your db.query results:
 * const res = await db.query<MismatchCase>(`SELECT * FROM ...`);
 */
export interface DbTables {
  mismatch_case: MismatchCase;
  mismatch_item: MismatchItem;
  transfer_order: TransferOrder;
  transfer_order_line: TransferOrderLine;
  movement_scores: MovementScore;
  ai_learning_log: AiLearningLog;
  adjustment_proposals: AdjustmentProposal;
  // ... add others as needed
}
