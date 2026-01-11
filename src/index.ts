import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(process.cwd(), '.env'), override: true });

import express from 'express';
import cors from 'cors';
import { db } from './db.js';
console.log("ENV CHECK:", process.cwd());
console.log("API KEY LOADED:", !!process.env.GEMINI_API_KEY, "Length:", process.env.GEMINI_API_KEY?.length);

// Import Routes
import authRoutes from './routes/auth.js';
import assistantRoutes from './routes/assistant.js';
import visualsRoutes from './routes/visuals.js';
import actionsRoutes from './routes/actions.js';
import mismatchRoutes from './routes/mismatches.js';
import inventoryRoutes from './routes/inventory.js';
import overviewRoutes from './routes/overview.js';
import controlTowerRoutes from './routes/controlTower.js';
import transferRoutes from './routes/transfers.js';
import notificationRoutes from './routes/notifications.js';
import erpRoutes from './routes/erp.js';
import auditRoutes from './routes/audit.js';
import approvalsRoutes from './routes/approvals.js';
import simRoutes from './routes/sim.js';
import scansRoutes from './routes/scans.js';
import reconciliationRoutes from './routes/reconciliation.js';
import analyticsRoutes from './routes/analytics.js';
import aiRoutes from './routes/ai.js';
import evidenceRoutes from './routes/evidence.js';
import documentRoutes from './routes/documents.js';
import webhookRoutes from './routes/webhooks.js';
import reportRoutes from './routes/reports.js';
import droneRoutes from './routes/drones.js';
import towerRoutes from './routes/tower.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: "50mb" }));

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/sim", simRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/evidence", evidenceRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/webhooks", webhookRoutes);
app.use('/api/report', reportRoutes);
app.use('/api/drones', droneRoutes);
app.use('/api/assistant', assistantRoutes); // MOUNTED

// Operational Routes (Express-Ready)
app.use('/api', actionsRoutes);
app.use('/api', mismatchRoutes);
app.use('/api', inventoryRoutes);
app.use('/api', overviewRoutes);
app.use('/api', controlTowerRoutes);
app.use('/api', transferRoutes);
app.use('/api', notificationRoutes);
app.use('/api', erpRoutes);
app.use('/api', auditRoutes);
app.use('/api', approvalsRoutes);
app.use('/api/evidence', evidenceRoutes);
app.use('/api', simRoutes);
app.use('/api', scansRoutes);
app.use('/api', reconciliationRoutes);
app.use('/api', analyticsRoutes);
app.use('/api', towerRoutes);

// Health Check
app.get('/api/health', (req: any, res: any) => {
    res.json({ status: 'online', node: 'NYX-CORE-1' });
});

// Session Check
app.get('/api/me', (req: any, res: any) => {
    // Mock session for demo
    res.json({
        ok: true,
        user: {
            id: 'demo-user',
            name: 'Demo User',
            role: 'admin',
            tenant_id: 'demo'
        }
    });
});

const PORT = 8787; // Keeping port 8787 for Frontend compatibility (User code had 3001)

app.listen(PORT, '0.0.0.0', async () => {
    console.log(`NYX Neural Core listening on port ${PORT}`);
    // Test DB Connection
    try {
        await db.query('SELECT NOW()');
        console.log('Database Connection: ACTIVE');
    } catch (e) {
        console.error('Database Connection: FAILED', e);
    }
});
// restart 3