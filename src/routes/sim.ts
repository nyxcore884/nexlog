import { Router } from "express";
import { cfg } from "../config.js";
import { z } from "zod";
import { q, withTx } from "../db.js";
import { assertIntranet, tenant, user, role } from "../auth.js";
import { id, simulateObservedQty } from "../sim/engine.js";
import { writeEvidence } from "../sim/evidence.js";
import { evaluateMismatch } from "../ai/scoring.js";

const router = Router();

// Create demo tenant baseline + warehouse + locations + skus + expected snapshot + 2 drones
router.post("/sim/bootstrap", async (req: any, res: any) => {
    assertIntranet(req);
    const t = tenant(req);

    const Body = z.object({
        warehouse_id: z.string().default("GORI"),
        name: z.string().default("Gori Warehouse"),
    });
    const b = Body.parse(req.body ?? {});

    const out = await withTx(async (c) => {
        // tenant
        await c.query(`insert into tenants (tenant_id, name) values ($1,$2) on conflict do nothing`, [t, `NYX Demo (${t})`]);

        // user record - FIX: Use Title Case 'Admin' to satisfy constraint
        // constraint: CHECK ((role = ANY (ARRAY['Operator'::text, 'Supervisor'::text, 'Auditor'::text, 'Admin'::text])))
        await c.query(
            `insert into app_users (user_id, tenant_id, display_name, role) values ($1,$2,$3,$4) 
             on conflict (user_id) do update set role=excluded.role`,
            [user(req), t, "Demo User", "Admin"]
        );

        // warehouse
        await c.query(
            `insert into warehouses (warehouse_id, tenant_id, code, name, location) values ($1,$2,$3,$4,$5)
         on conflict (warehouse_id) do update set name=excluded.name`,
            [b.warehouse_id, t, b.warehouse_id, b.name, "Gori, Georgia"]
        );

        // locations (Expanded for "huge stock investigation")
        const aisles = ["A01", "A02", "A03", "A04", "A05", "A06"]; // increased from 4
        const racks = ["R01", "R02", "R03", "R04"]; // increased from 3
        const levels = ["L01", "L02", "L03", "L04"];
        const slots = ["S001", "S002", "S003", "S004", "S005"];

        // Batch insert locations to avoid N+1 query latency
        const locValues: any[] = [];
        const locParams: any[] = [];
        let pIdx = 1;

        for (const a of aisles) for (const r of racks) for (const l of levels) for (const s of slots) {
            const key = `${a}|${r}|${l}|${s}`;
            locValues.push(`($${pIdx++},$${pIdx++},$${pIdx++},$${pIdx++},$${pIdx++},$${pIdx++},$${pIdx++})`);
            locParams.push(t, b.warehouse_id, a, r, l, s, key);
        }

        // Chunking to avoid parameter limit (max 65535, here ~3500 params, safe)
        if (locValues.length > 0) {
            await c.query(
                `insert into locations (tenant_id, warehouse_id, aisle, rack, level, slot, location_key)
                 values ${locValues.join(",")}
                 on conflict do nothing`,
                locParams
            );
        }

        // SKUs (not “template”, but demo catalog)
        const skuList = [
            ["SKU-000123", "Product A"],
            ["SKU-000456", "Product B"],
            ["SKU-000789", "Product C"],
            ["SKU-001111", "Product D"],
            ["SKU-002222", "Product E"],
            ["SKU-003333", "Product F"],
            ["SKU-004444", "Product G"],
            ["SKU-005555", "Product H"],
            ["SKU-006666", "Product I"],
            ["SKU-007777", "Product J"],
        ];

        for (const [code, name] of skuList) {
            // Determine mock cost based on SKU index to be deterministic
            // Extract number, mod 100, + 10. e.g. 123 -> 23+10=33
            const num = parseInt(code.replace(/\D/g, "") || "0");
            const cost = (num % 100) + 10.50;

            await c.query(
                `insert into skus (tenant_id, sku_code, name, uom, standard_cost) values ($1,$2,$3,'pcs', $4) 
                     on conflict (tenant_id, sku_code) do update set standard_cost=excluded.standard_cost`,
                [t, code, name, cost]
            );
        }

        // expected snapshot
        const snapshotId = id("snap");
        const takenAt = new Date().toISOString();
        await c.query(
            `insert into inventory_snapshots (snapshot_id, tenant_id, warehouse_id, taken_at, source)
         values ($1,$2,$3,$4,'sim_erp')`,
            [snapshotId, t, b.warehouse_id, takenAt]
        );

        // Distribute expected quantities over ALL locations (approx 480)
        const locs = await c.query(
            `select location_key from locations where tenant_id=$1 and warehouse_id=$2 order by location_key asc limit 600`,
            [t, b.warehouse_id]
        );

        const snapValues: any[] = [];
        const snapParams: any[] = [];
        let sIdx = 1;

        for (let i = 0; i < locs.rows.length; i++) {
            const location_key = locs.rows[i].location_key as string;
            const sku = skuList[i % skuList.length][0];
            const expected = 20 + (i % 6) * 15; // 20..95

            snapValues.push(`($${sIdx++},$${sIdx++},$${sIdx++},$${sIdx++},$${sIdx++},$${sIdx++})`);
            snapParams.push(snapshotId, t, sku, b.warehouse_id, location_key, expected);
        }

        if (snapValues.length > 0) {
            // Postgres param limit ~65535. 6 params * 600 rows = 3600. Safe.
            await c.query(
                `insert into inventory_snapshot_rows (snapshot_id, tenant_id, sku_code, warehouse_id, location_key, expected_qty)
                 values ${snapValues.join(",")}
                 on conflict do nothing`,
                snapParams
            );
        }

        // drones
        const d1 = "NYX-DRN-01";
        const d2 = "NYX-DRN-02";
        await c.query(
            `insert into drones (drone_id, tenant_id, label, status, battery_pct, pos_x, pos_y)
         values ($1,$2,$3,'IDLE',100,0,0) on conflict do nothing`,
            [d1, t, d1]
        );
        await c.query(
            `insert into drones (drone_id, tenant_id, label, status, battery_pct, pos_x, pos_y)
         values ($1,$2,$3,'IDLE',100,10,0) on conflict do nothing`,
            [d2, t, d2]
        );

        await c.query(
            `insert into audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
         values ($1,$2,$3,'sim_bootstrap','warehouse',$4,$5)`,
            [t, user(req), "Admin", b.warehouse_id, JSON.stringify({ snapshotId })]
        );

        // ========================================
        // PHASE 2: Network Intelligence Demo Data
        // ========================================

        // Create second warehouse for transfers
        const destWarehouse = "TBIL";
        await c.query(
            `insert into warehouses (warehouse_id, tenant_id, code, name, location) values ($1,$2,$3,$4,$5)
         on conflict (warehouse_id) do update set name=excluded.name`,
            [destWarehouse, t, destWarehouse, "Tbilisi Hub", "Tbilisi, Georgia"]
        );

        // Transfer Orders with various statuses
        const transfers = [
            { id: "TO-DEMO-001", status: "in_transit", priority: "high", daysAgo: 2 },
            { id: "TO-DEMO-002", status: "shipped", priority: "normal", daysAgo: 1 },
            { id: "TO-DEMO-003", status: "picking", priority: "urgent", daysAgo: 0 },
            { id: "TO-DEMO-004", status: "confirmed", priority: "normal", daysAgo: 0 },
        ];

        for (const to of transfers) {
            // First ensure the user exists if different from main user
            if (to.id === "TO-DEMO-001") {
                await c.query(
                    `insert into app_users (user_id, tenant_id, display_name, role) values ($1,$2,$3,$4) 
                     on conflict (user_id) do nothing`,
                    ["operator@nyx.ge", t, "Operator", "Operator"]
                );
            }

            const creator = to.id === "TO-DEMO-001" ? "operator@nyx.ge" : user(req);

            await c.query(
                `insert into transfer_order 
                    (order_id, tenant_id, origin_warehouse_id, destination_warehouse_id, status, priority, 
                     expected_ship_date, expected_arrive_date, created_by)
                    values ($1, $2, $3, $4, $5, $6, NOW() - interval '${to.daysAgo} days', NOW() + interval '1 day', $7)
                    on conflict (order_id) do nothing`,
                [to.id, t, b.warehouse_id, destWarehouse, to.status, to.priority, creator]
            );

            // Add lines to each transfer
            for (let i = 0; i < 3; i++) {
                const lineId = `TOL-${to.id}-${i}`;
                const sku = skuList[i % skuList.length][0];
                await c.query(
                    `insert into transfer_order_line (line_id, order_id, sku_code, qty_ordered, unit_value)
                        values ($1, $2, $3, $4, $5) on conflict do nothing`,
                    [lineId, to.id, sku, 50 + i * 20, 15.99]
                );
            }
        }

        // Shipments with various statuses
        const shipments = [
            { id: "SHP-DEMO-001", orderId: "TO-DEMO-001", status: "in_transit", carrier: "GeoCargo", risk: 0.85, isLate: true, hoursAgo: 6 },
            { id: "SHP-DEMO-002", orderId: "TO-DEMO-001", status: "in_transit", carrier: "SwiftLogistics", risk: 0.45, isLate: false, hoursAgo: 3 },
            { id: "SHP-DEMO-003", orderId: "TO-DEMO-002", status: "departed", carrier: "GeoCargo", risk: 0.72, isLate: false, hoursAgo: 1 },
            { id: "SHP-DEMO-004", orderId: "TO-DEMO-002", status: "loading", carrier: "TruckItGE", risk: 0.35, isLate: false, hoursAgo: 0 },
            { id: "SHP-DEMO-005", orderId: "TO-DEMO-003", status: "arrived", carrier: "SwiftLogistics", risk: 0.55, isLate: true, hoursAgo: 8 },
        ];

        for (const sh of shipments) {
            const eta = sh.isLate
                ? `NOW() - interval '${Math.floor(Math.random() * 4) + 1} hours'`
                : `NOW() + interval '${Math.floor(Math.random() * 8) + 2} hours'`;

            await c.query(
                `insert into movement_shipment 
                    (shipment_id, tenant_id, order_id, carrier, carrier_ref, vehicle_ref, driver_name, seal_number, 
                     status, total_packages, departed_at, eta)
                    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 3, NOW() - interval '${sh.hoursAgo} hours', ${eta})
                    on conflict (shipment_id) do nothing`,
                [sh.id, t, sh.orderId, sh.carrier, `TRK-${sh.id.slice(-3)}`, `GE-${100 + Math.floor(Math.random() * 900)}`,
                ["Giorgi K.", "Lasha M.", "Davit T."][Math.floor(Math.random() * 3)], `SEAL-${1000 + Math.floor(Math.random() * 9000)}`, sh.status]
            );

            // Add packages to each shipment
            for (let i = 0; i < 3; i++) {
                const pkgId = `PKG-${sh.id}-${i}`;
                const contents = skuList.slice(i, i + 2).map(s => ({ sku_code: s[0], qty: 20 + i * 10 }));
                await c.query(
                    `insert into movement_package (package_id, shipment_id, package_type, package_ref, weight, contents, status)
                        values ($1, $2, 'pallet', $3, $4, $5, 'loaded') on conflict do nothing`,
                    [pkgId, sh.id, `PAL-${sh.id.slice(-3)}-${i}`, 120 + i * 30, JSON.stringify(contents)]
                );
            }

            // Add movement events (timeline)
            const eventTypes = sh.status === 'loading' ? ['created']
                : sh.status === 'departed' ? ['created', 'load', 'seal', 'depart']
                    : sh.status === 'in_transit' ? ['created', 'load', 'seal', 'depart', 'checkpoint']
                        : sh.status === 'arrived' ? ['created', 'load', 'seal', 'depart', 'checkpoint', 'arrive']
                            : ['created'];

            let evtTime = sh.hoursAgo;
            for (const evtType of eventTypes) {
                const evtId = `EVT-${sh.id}-${evtType}`;
                await c.query(
                    `insert into movement_event (event_id, tenant_id, shipment_id, event_type, location, operator, created_at)
                        values ($1, $2, $3, $4, $5, $6, NOW() - interval '${evtTime} hours') on conflict do nothing`,
                    [evtId, t, sh.id, evtType, evtType === 'depart' ? b.warehouse_id : evtType === 'arrive' ? destWarehouse : 'En Route',
                        ["operator1", "operator2", "driver"][Math.floor(Math.random() * 3)]]
                );
                evtTime -= 1;
            }

            // Add risk scores
            const scoreId = `SC-${sh.id}`;
            const riskFactors = [];
            if (sh.isLate) riskFactors.push({ factor: "late_shipment", weight: 0.4, value: true, explanation: "Shipment past ETA" });
            if (sh.risk > 0.7) riskFactors.push({ factor: "carrier_history", weight: 0.3, value: "poor", explanation: "Carrier has history of issues" });
            if (sh.risk > 0.5) riskFactors.push({ factor: "no_recent_update", weight: 0.2, value: true, explanation: "No checkpoint in 4+ hours" });

            await c.query(
                `insert into movement_scores (score_id, shipment_id, confidence_score, risk_score, sla_risk_score, 
                     top_risk_factors, recommended_action, explanation)
                    values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (score_id) do nothing`,
                [scoreId, sh.id, 1 - sh.risk, sh.risk, sh.isLate ? 0.9 : 0.2, JSON.stringify(riskFactors),
                    sh.risk > 0.7 ? "escalate" : sh.risk > 0.5 ? "monitor" : "no_action",
                    sh.risk > 0.7 ? "High risk - requires immediate attention" : "Normal operations"]
            );
        }

        // Add some discrepancies
        const discrepancies = [
            { shipId: "SHP-DEMO-005", type: "short", sku: "SKU-000123", expected: 50, received: 47 },
            { shipId: "SHP-DEMO-005", type: "damaged", sku: "SKU-000456", expected: 30, received: 28 },
        ];

        for (const disc of discrepancies) {
            const discId = `DISC-${disc.shipId}-${disc.sku}`;
            await c.query(
                `insert into movement_discrepancy 
                    (discrepancy_id, tenant_id, shipment_id, discrepancy_type, sku_code, expected_qty, received_qty, delta, severity, status)
                    values ($1, $2, $3, $4, $5, $6, $7, $8, 'medium', 'open') on conflict do nothing`,
                [discId, t, disc.shipId, disc.type, disc.sku, disc.expected, disc.received, disc.received - disc.expected]
            );
        }

        return {
            warehouse_id: b.warehouse_id, snapshot_id: snapshotId, taken_at: takenAt, drones: [d1, d2],
            phase2_demo: { transfers: transfers.length, shipments: shipments.length, discrepancies: discrepancies.length }
        };
    });

    res.json({ ok: true, result: out });
});


// Start mission: creates scan_session(s) and sets drone status
// Supports single drone OR "FLEET" mode (auto-dispatch)
router.post("/sim/start-mission", async (req: any, res: any) => {
    assertIntranet(req);
    const t = tenant(req);

    const Body = z.object({
        warehouse_id: z.string(),
        drone_id: z.string(), // "NYX-DRN-01" or "FLEET"
        zones: z.array(z.string()).default(["A01", "A02"]),
        speed: z.number().default(1.2),
        light: z.number().default(0.75)
    });
    const b = Body.parse(req.body ?? {});

    await withTx(async (c) => {
        // Determine which drones to use
        let droneIds: string[] = [];

        if (b.drone_id === 'FLEET') {
            // Find all available drones
            const avail = await c.query(
                `select drone_id from drones where tenant_id=$1`, // Use all drones for demo (ignore status to force restart)
                [t]
            );
            droneIds = avail.rows.map(r => r.drone_id);
            // If no drones, ensure we have at least 3 for the demo
            if (droneIds.length < 3) {
                // Should have been bootstrapped, but just in case
                droneIds = ["NYX-DRN-01", "NYX-DRN-02", "NYX-DRN-03"];
                for (const d of droneIds) {
                    await c.query(
                        `insert into drones (drone_id, tenant_id, label, status, battery_pct, pos_x, pos_y)
                         values ($1,$2,$3,'IDLE',100,0,0) on conflict (drone_id) do nothing`,
                        [d, t, d]
                    );
                }
            }
        } else {
            droneIds = [b.drone_id];
        }

        const session_ids: string[] = [];

        // Distribute zones among drones (Sectors)
        // e.g. 6 zones, 3 drones -> 2 zones each
        const zonesPerDrone = Math.ceil(b.zones.length / droneIds.length);

        for (let i = 0; i < droneIds.length; i++) {
            const droneId = droneIds[i];
            // Slice sectors: Drone 0 gets 0..2, Drone 1 gets 2..4, etc.
            const startStr = i * zonesPerDrone;
            const myZones = b.zones.slice(startStr, startStr + zonesPerDrone);

            // If drone has no zones (e.g. more drones than zones), skip or give it a patrol route? 
            // For now, let's just skip if empty, unless it's the first drone (must have something)
            if (myZones.length === 0 && i > 0) continue;
            const activeZones = myZones.length > 0 ? myZones : b.zones; // Fallback if math weird

            // Calculate duration for THIS drone's sector
            const prefixes = activeZones.map((z: string) => `${z}|%`);
            const countRes = await c.query( // reuse transaction client
                `select count(*) as c from inventory_snapshot_rows 
                 where tenant_id=$1 and warehouse_id=$2 and location_key like any($3)`,
                [t, b.warehouse_id, prefixes]
            );
            const totalItems = parseInt(countRes.rows[0]?.c || "0");
            const calculatedSteps = Math.ceil(totalItems / 3) + 4;

            const session_id = id("sess");
            session_ids.push(session_id);

            const mission = {
                zones: activeZones,
                speed: b.speed,
                light: b.light,
                step: 0,
                steps_total: Math.max(8, calculatedSteps),
                phase: "TAKEOFF"
            };


            await c.query(
                `update scan_sessions set status='failed' where tenant_id=$1 and drone_id=$2 and status='active'`,
                [t, droneId]
            );

            await c.query(
                `insert into scan_sessions (session_id, tenant_id, warehouse_id, drone_id, start_at, status, mission_json)
                 values ($1,$2,$3,$4,now(),'active',$5::jsonb)`,
                [session_id, t, b.warehouse_id, droneId, JSON.stringify(mission)]
            );

            // Stagger takeoff slightly? No, "organized" means simultaneous
            await c.query(
                `update drones set status='TAKEOFF', last_heartbeat=now() where tenant_id=$1 and drone_id=$2`,
                [t, droneId]
            );

            await c.query(
                `insert into audit_log (tenant_id, actor, actor_role, action, entity_type, entity_id, details)
                 values ($1,$2,$3,'mission_start','scan_session',$4,$5)`,
                [t, user(req), "Admin", session_id, JSON.stringify({ drone_id: droneId, zones: activeZones })]
            );
        }

        // Return array of sessions (frontend must handle array or single object for backward compat)
        // We'll wrap in `sessions` array but also keep `session_id` for single-drone legacy compat
        return {
            session_id: session_ids[0],
            sessions: session_ids,
            drones_dispatched: droneIds.length
        };
    }).then(result => res.json({ ok: true, result }));
});

// Emergency Stop / Reset
router.post("/sim/stop-mission", async (req: any, res: any) => {
    assertIntranet(req);
    const t = tenant(req);

    await withTx(async (c) => {
        // Cancel all active sessions
        await c.query(
            `update scan_sessions set status='cancelled', end_at=now() where tenant_id=$1 and status='active'`,
            [t]
        );
        // Force drones to IDLE
        await c.query(
            `update drones set status='IDLE' where tenant_id=$1`,
            [t]
        );
    });

    res.json({ ok: true });
});

// Tick: advances simulation for active session → adds telemetry → produces detections → runs reconciliation
router.post("/sim/tick", async (req: any, res: any) => {
    assertIntranet(req);
    const t = tenant(req);

    const Body = z.object({ session_id: z.string() });
    const { session_id } = Body.parse(req.body ?? {});

    const sessions = await q<any>(
        `select session_id, warehouse_id, drone_id, mission_json
        from scan_sessions where tenant_id=$1 and session_id=$2 and status='active'`,
        [t, session_id]
    );
    if (!sessions.length) {
        res.json({ ok: false, error: "No active session" });
        return;
    }

    const s = sessions[0];
    const mission = s.mission_json ?? {};
    const step = Number(mission.step ?? 0) + 1;
    const steps_total = Number(mission.steps_total ?? 12);
    const speed = Number(mission.speed ?? 1.2);
    const light = Number(mission.light ?? 0.75);

    // phase progression
    let phase = mission.phase ?? "TAKEOFF";
    if (step <= 2) phase = "TRANSIT";
    else if (step <= steps_total - 3) phase = "SCAN";
    else if (step <= steps_total - 1) phase = "RETURN";
    else phase = "LAND";

    const batteryDrain = phase === "SCAN" ? 2.5 : 1.2;

    // get drone
    const drones = await q<any>(
        `select drone_id, battery_pct, pos_x, pos_y from drones where tenant_id=$1 and drone_id=$2`,
        [t, s.drone_id]
    );
    const d = drones[0];

    const validZones: string[] = mission.zones || ["A01", "A02"];
    const prefixes = validZones.map(z => `${z}|%`);

    const expectedRows = await q<any>(
        `select sku_code, location_key, expected_qty
        from inventory_snapshot_rows
        where tenant_id=$1 and warehouse_id=$2
        and location_key like any($3)
        order by location_key asc`,
        [t, s.warehouse_id, prefixes]
    );

    // Identify target location (item we are about to scan)
    const startIdx = (step * 3) % (expectedRows.length || 1);
    const targetRow = expectedRows[startIdx];

    // Calculate Target X/Y based on Location Key (e.g. "A01|R02..")
    let targetX = 0;
    let targetY = 0;

    if (targetRow) {
        const parts = targetRow.location_key.split('|'); // [A01, R01, L01, S001]
        const aisleNum = parseInt(parts[0].replace(/\D/g, '')) || 1;
        const rackNum = parseInt(parts[1].replace(/\D/g, '')) || 1;

        // Map layout: Aisles spread on X (0-20), Racks on Y (0-10)
        targetX = aisleNum * 3; // A01=3, A06=18
        targetY = rackNum * 2;  // R01=2, R04=8
    } else {
        // Return to base if no targets
        targetX = 0;
        targetY = 0;
    }

    // Move drone towards target
    const currentX = Number(d.pos_x);
    const currentY = Number(d.pos_y);
    const dx = targetX - currentX;
    const dy = targetY - currentY;
    const dist = Math.sqrt(dx * dx + dy * dy);

    // Move at mission speed
    const moveStep = speed * 2; // scale factor
    let newX = currentX;
    let newY = currentY;

    if (dist <= moveStep) {
        newX = targetX;
        newY = targetY;
    } else {
        newX = currentX + (dx / dist) * moveStep;
        newY = currentY + (dy / dist) * moveStep;
    }

    const pos_x = newX;
    const pos_y = newY;
    const battery = Math.max(0, Number(d.battery_pct) - batteryDrain);

    const newDetections: any[] = [];
    const newEvidenceAssets: any[] = [];

    if (phase === "SCAN") {
        // each tick scans ~3 locations
        const startIdx = (step * 3) % expectedRows.length;
        const slice = expectedRows.slice(startIdx, startIdx + 3);

        for (const row of slice) {
            // "true quantity drift" hidden
            const drift = (Math.random() < 0.35) ? (Math.random() < 0.5 ? -2 : 2) : 0;
            const trueQty = Math.max(0, Number(row.expected_qty) + drift);
            const sim = simulateObservedQty(trueQty, speed, light);

            const detection_id = id("det");
            const asset_id = id("ev");

            // evidence content
            const evidenceText =
                `NYX EVIDENCE FRAME\n` +
                `session=${session_id}\n` +
                `warehouse=${s.warehouse_id}\n` +
                `location=${row.location_key}\n` +
                `sku=${row.sku_code}\n` +
                `expected=${row.expected_qty}\n` +
                `observed=${sim.observed}\n` +
                `confidence=${sim.confidence}\n` +
                `phase=${phase}\n` +
                `ts=${new Date().toISOString()}\n`;

            writeEvidence(asset_id, evidenceText);

            newDetections.push({
                detection_id,
                sku_code: row.sku_code,
                location_key: row.location_key,
                observed_qty: sim.observed,
                confidence: sim.confidence,
                asset_id
            });

            newEvidenceAssets.push({
                asset_id,
                asset_type: "frame",
                uri: `/api/evidence/file/${asset_id}`,
                thumbnail_uri: `/api/evidence/file/${asset_id}?thumb=1`,
                captured_at: new Date().toISOString(),
                meta: { location_key: row.location_key, sku_code: row.sku_code }
            });
        }
    }

    const done = step >= steps_total;

    await withTx(async (c) => {
        // update mission + drone
        await c.query(
            `update scan_sessions set mission_json=$3::jsonb ${done ? ", status='completed', end_at=now()" : ""} where tenant_id=$1 and session_id=$2`,
            [t, session_id, JSON.stringify({ ...mission, step, phase })]
        );

        // SYNC DRONE STATE (Crucial for HUD)
        await c.query(
            `update drones set 
             pos_x=$3, pos_y=$4, battery_pct=$5, 
             status=$6, last_heartbeat=now() 
             where tenant_id=$1 and drone_id=$2`,
            [t, s.drone_id, pos_x, pos_y, battery, done ? 'IDLE' : 'ACTIVE']
        );

        const droneStatus =
            battery <= 5 ? "FAULT" :
                done ? "IDLE" :
                    (phase as any);

        await c.query(
            `update drones set status=$3, battery_pct=$4, pos_x=$5, pos_y=$6, last_heartbeat=now()
          where tenant_id=$1 and drone_id=$2`,
            [t, s.drone_id, droneStatus, battery, pos_x, pos_y]
        );

        await c.query(
            `insert into drone_telemetry (tenant_id, drone_id, status, battery_pct, pos_x, pos_y, meta)
          values ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
            [t, s.drone_id, droneStatus, battery, pos_x, pos_y, JSON.stringify({ phase, step, speed, light })]
        );

        // insert evidence + detections
        for (const ev of newEvidenceAssets) {
            await c.query(
                `insert into evidence_assets (asset_id, tenant_id, session_id, asset_type, uri, thumbnail_uri, captured_at, meta)
            values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
                [ev.asset_id, t, session_id, ev.asset_type, ev.uri, ev.thumbnail_uri, ev.captured_at, JSON.stringify(ev.meta)]
            );
        }
        for (const det of newDetections) {
            await c.query(
                `insert into detections (detection_id, tenant_id, session_id, sku_code, location_key, observed_qty, confidence, meta)
            values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
                [det.detection_id, t, session_id, det.sku_code, det.location_key, det.observed_qty, det.confidence, JSON.stringify({ asset_id: det.asset_id })]
            );

            // reconciliation row computed per detection (simple MVP)
            const exp = expectedRows.find((x: any) => x.sku_code === det.sku_code && x.location_key === det.location_key);
            if (exp) {
                const expected_qty = Number(exp.expected_qty);
                const observed_qty = Number(det.observed_qty);
                const delta = observed_qty - expected_qty;

                // Fetch cost
                const skuRes = await c.query(`select standard_cost from skus where tenant_id=$1 and sku_code=$2`, [t, det.sku_code]);
                const unitCost = Number(skuRes.rows[0]?.standard_cost || 0);

                // Fetch history (failures in last 7 days)
                const historyRes = await c.query(
                    `select count(*)::int as c from reconciliation_results 
                          where tenant_id=$1 and warehouse_id=$2 and location_key=$3 and severity in ('high','critical') 
                          and created_at > now() - interval '7 days'`,
                    [t, s.warehouse_id, det.location_key]
                );
                const locFailures = historyRes.rows[0]?.c || 0;

                // REAL DETERMINISTIC SCORING (No more Math.random)
                const locationReliability = Math.max(0.1, 1 - (locFailures * 0.15));
                const hoursSinceLastScan = 2; // Mock freshness
                const scores = evaluateMismatch(expected_qty, observed_qty, unitCost, locationReliability, hoursSinceLastScan);

                await c.query(
                    `insert into reconciliation_results
              (result_id, tenant_id, warehouse_id, session_id, sku_code, location_key, expected_qty, observed_qty, delta,
               severity, confidence_final, status, evidence_asset_ids)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',$12::jsonb)`,
                    [
                        id("recon"),
                        t,
                        s.warehouse_id,
                        session_id,
                        det.sku_code,
                        det.location_key,
                        expected_qty,
                        observed_qty,
                        delta,
                        scores.severity,
                        scores.confidence,
                        JSON.stringify([det.asset_id])
                    ]
                );
            }
        }
    });

    // Trigger n8n webhook if mission is done
    if (done && cfg.n8nWebhookUrl) {
        fetch(cfg.n8nWebhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                session_id,
                tenant_id: t,
                warehouse_id: s.warehouse_id
            })
        }).catch(e => console.error("Failed to trigger n8n webhook:", e));
    }

    res.json({ ok: true, result: { session_id, step, phase, done, new_detections: newDetections.length } });
});

// State snapshot for UI polling
router.get("/sim/state", async (req: any, res: any) => {
    assertIntranet(req);
    const t = tenant(req);
    const warehouse_id = (req.query as any).warehouse_id ?? "GORI";

    const drones = await q<any>(
        `select drone_id, label, status, battery_pct, pos_x, pos_y, last_heartbeat::text as last_heartbeat
       from drones where tenant_id=$1 order by drone_id asc`,
        [t]
    );

    const activeSessions = await q<any>(
        `select session_id, warehouse_id, drone_id, start_at::text as start_at, status, mission_json
       from scan_sessions where tenant_id=$1 and warehouse_id=$2
       order by start_at desc limit 5`,
        [t, warehouse_id]
    );

    const mismatches = await q<any>(
        `select result_id as id, sku_code as sku, location_key as location, 
              expected_qty as expected, observed_qty as observed, delta, severity, confidence_final as confidence
             from reconciliation_results 
             where tenant_id=$1 and warehouse_id=$2 and status='open'
             order by confidence_final desc limit 100`,
        [t, warehouse_id]
    );

    res.json({ ok: true, result: { drones, sessions: activeSessions, mismatches } });
});
export default router;
