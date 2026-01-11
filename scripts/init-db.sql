-- =============================================================================
-- NYX Database Initialization Script
-- =============================================================================
-- This script runs when PostgreSQL container is first created.
-- It creates the database schema and seeds demo data.
-- =============================================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =============================================================================
-- Core Tables
-- =============================================================================

-- Tenants
CREATE TABLE IF NOT EXISTS tenants (
    tenant_id VARCHAR(50) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Users
CREATE TABLE IF NOT EXISTS users (
    user_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50) REFERENCES tenants(tenant_id),
    email VARCHAR(255) NOT NULL,
    name VARCHAR(255),
    role VARCHAR(50) DEFAULT 'operator',
    created_at TIMESTAMP DEFAULT NOW()
);

-- Warehouses
CREATE TABLE IF NOT EXISTS warehouses (
    warehouse_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50) REFERENCES tenants(tenant_id),
    name VARCHAR(255) NOT NULL,
    address TEXT,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Locations
CREATE TABLE IF NOT EXISTS locations (
    location_key VARCHAR(100) PRIMARY KEY,
    tenant_id VARCHAR(50) REFERENCES tenants(tenant_id),
    warehouse_id VARCHAR(50) REFERENCES warehouses(warehouse_id),
    aisle VARCHAR(10),
    rack VARCHAR(10),
    level VARCHAR(10),
    slot VARCHAR(10),
    created_at TIMESTAMP DEFAULT NOW()
);

-- SKUs
CREATE TABLE IF NOT EXISTS skus (
    sku_code VARCHAR(50),
    tenant_id VARCHAR(50) REFERENCES tenants(tenant_id),
    name VARCHAR(255) NOT NULL,
    std_cost DECIMAL(10,2) DEFAULT 0,
    uom VARCHAR(20) DEFAULT 'EA',
    created_at TIMESTAMP DEFAULT NOW(),
    PRIMARY KEY (sku_code, tenant_id)
);

-- =============================================================================
-- Inventory Tables
-- =============================================================================

-- Expected Snapshot (ERP baseline)
CREATE TABLE IF NOT EXISTS expected_snapshot (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50),
    warehouse_id VARCHAR(50),
    location_key VARCHAR(100),
    sku_code VARCHAR(50),
    expected_qty DECIMAL(10,2),
    snapshot_date DATE DEFAULT CURRENT_DATE,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Detections (from drone scans)
CREATE TABLE IF NOT EXISTS detections (
    detection_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50),
    session_id VARCHAR(50),
    warehouse_id VARCHAR(50),
    location_key VARCHAR(100),
    sku_code VARCHAR(50),
    measured_qty DECIMAL(10,2),
    confidence DECIMAL(5,4) DEFAULT 1.0,
    evidence_path TEXT,
    evidence_hash VARCHAR(64),
    created_at TIMESTAMP DEFAULT NOW()
);

-- Mismatch Cases
CREATE TABLE IF NOT EXISTS mismatch_cases (
    case_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50),
    session_id VARCHAR(50),
    detection_id VARCHAR(50) REFERENCES detections(detection_id),
    location_key VARCHAR(100),
    sku_code VARCHAR(50),
    expected_qty DECIMAL(10,2),
    measured_qty DECIMAL(10,2),
    delta_qty DECIMAL(10,2),
    exposure_usd DECIMAL(12,2),
    severity VARCHAR(20) DEFAULT 'medium',
    status VARCHAR(50) DEFAULT 'open',
    resolution TEXT,
    resolved_by VARCHAR(50),
    resolved_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Adjustment Proposals
CREATE TABLE IF NOT EXISTS adjustment_proposals (
    proposal_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50),
    case_id VARCHAR(50) REFERENCES mismatch_cases(case_id),
    proposal_type VARCHAR(50),
    recommended_action VARCHAR(255),
    justification TEXT,
    risk_score DECIMAL(5,4),
    status VARCHAR(50) DEFAULT 'pending',
    approved_by VARCHAR(50),
    approved_at TIMESTAMP,
    erp_transaction_id VARCHAR(100),
    created_at TIMESTAMP DEFAULT NOW()
);

-- =============================================================================
-- Audit Log (Immutable)
-- =============================================================================

CREATE TABLE IF NOT EXISTS audit_log (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50),
    actor VARCHAR(100),
    actor_role VARCHAR(50),
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50),
    entity_id VARCHAR(100),
    details JSONB,
    payload_hash VARCHAR(64),
    ip_address VARCHAR(45),
    created_at TIMESTAMP DEFAULT NOW()
);

-- Index for audit log queries
CREATE INDEX IF NOT EXISTS idx_audit_log_tenant ON audit_log(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);

-- =============================================================================
-- AI Learning Log
-- =============================================================================

CREATE TABLE IF NOT EXISTS ai_learning_log (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50),
    case_id VARCHAR(50),
    model_name VARCHAR(100),
    model_version VARCHAR(50),
    input_data JSONB,
    output_data JSONB,
    risk_score DECIMAL(5,4),
    recommendation VARCHAR(255),
    human_decision VARCHAR(50),
    feedback_score DECIMAL(5,2),
    created_at TIMESTAMP DEFAULT NOW()
);

-- =============================================================================
-- Scan Sessions
-- =============================================================================

CREATE TABLE IF NOT EXISTS scan_sessions (
    session_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50),
    warehouse_id VARCHAR(50),
    drone_id VARCHAR(50),
    status VARCHAR(50) DEFAULT 'in_progress',
    started_at TIMESTAMP DEFAULT NOW(),
    completed_at TIMESTAMP,
    detection_count INTEGER DEFAULT 0,
    mismatch_count INTEGER DEFAULT 0,
    total_exposure_usd DECIMAL(12,2) DEFAULT 0
);

-- =============================================================================
-- Drones
-- =============================================================================

CREATE TABLE IF NOT EXISTS drones (
    drone_id VARCHAR(50) PRIMARY KEY,
    tenant_id VARCHAR(50),
    label VARCHAR(100),
    status VARCHAR(50) DEFAULT 'IDLE',
    battery_pct INTEGER DEFAULT 100,
    pos_x DECIMAL(10,2),
    pos_y DECIMAL(10,2),
    last_seen TIMESTAMP DEFAULT NOW()
);

-- =============================================================================
-- Insert Demo Tenant
-- =============================================================================

INSERT INTO tenants (tenant_id, name) 
VALUES ('demo', 'NYX Demo Tenant')
ON CONFLICT DO NOTHING;

-- Done!
SELECT 'Database initialized successfully' AS status;
