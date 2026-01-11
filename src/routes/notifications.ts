import { Router } from "express";
import { q } from "../db.js";
import { assertIntranet, tenant } from "../auth.js";
import { cfg } from "../config.js";

const router = Router();

/**
 * Push Notification Service
 * Sends alerts via n8n webhook and stores notifications for UI polling
 */

interface NotificationPayload {
    type: 'high_risk' | 'late_shipment' | 'discrepancy' | 'low_confidence' | 'approval_needed' | 'erp_sync';
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
    entity_type: string;
    entity_id: string;
    action_url?: string;
    data?: Record<string, any>;
}

// ========================================
// Notification APIs
// ========================================

/**
 * GET /notifications
 * Get recent notifications for the current tenant
 */
router.get("/notifications", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { unread_only, limit = "20" } = req.query;

        let sql = `
      SELECT * FROM notifications
      WHERE tenant_id = $1
      ${unread_only === 'true' ? 'AND read_at IS NULL' : ''}
      ORDER BY created_at DESC
      LIMIT $2
    `;

        const notifications = await q(sql, [t, parseInt(limit as string)]);

        const unreadCount = await q(
            `SELECT count(*) as cnt FROM notifications WHERE tenant_id = $1 AND read_at IS NULL`,
            [t]
        );

        res.json({
            ok: true,
            result: {
                notifications,
                unread_count: parseInt(unreadCount[0]?.cnt || '0')
            }
        });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /notifications/:id/read
 * Mark a notification as read
 */
router.post("/notifications/:id/read", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const { id } = req.params;

        await q(`UPDATE notifications SET read_at = NOW() WHERE notification_id = $1 AND tenant_id = $2`, [id, t]);

        res.json({ ok: true });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /notifications/mark-all-read
 * Mark all notifications as read
 */
router.post("/notifications/mark-all-read", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        await q(`UPDATE notifications SET read_at = NOW() WHERE tenant_id = $1 AND read_at IS NULL`, [t]);

        res.json({ ok: true });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /notifications/send
 * Send a notification (internal use or manual trigger)
 */
router.post("/notifications/send", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);
        const body = req.body as NotificationPayload;

        const result = await sendNotification(t, body);
        res.json({ ok: true, result });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * POST /notifications/check-alerts
 * Check for conditions that should trigger alerts
 */
router.post("/notifications/check-alerts", async (req: any, res: any) => {
    try {
        assertIntranet(req);
        const t = tenant(req);

        const alerts: string[] = [];

        // Check for high-risk shipments
        const highRisk = await q(`
      SELECT ms.shipment_id, sc.risk_score
      FROM movement_shipment ms
      JOIN movement_scores sc ON sc.shipment_id = ms.shipment_id
      WHERE ms.tenant_id = $1 
        AND sc.risk_score > 0.8
        AND ms.status NOT IN ('completed', 'cancelled')
        AND NOT EXISTS (
          SELECT 1 FROM notifications n 
          WHERE n.entity_id = ms.shipment_id 
            AND n.type = 'high_risk'
            AND n.created_at > NOW() - INTERVAL '1 hour'
        )
    `, [t]);

        for (const s of highRisk) {
            await sendNotification(t, {
                type: 'high_risk',
                severity: 'critical',
                title: 'High Risk Shipment',
                message: `Shipment ${s.shipment_id} has risk score ${(s.risk_score * 100).toFixed(0)}%`,
                entity_type: 'shipment',
                entity_id: s.shipment_id,
                action_url: `/control-tower?shipment=${s.shipment_id}`
            });
            alerts.push(`high_risk:${s.shipment_id}`);
        }

        // Check for late shipments
        const late = await q(`
      SELECT shipment_id, eta
      FROM movement_shipment
      WHERE tenant_id = $1 
        AND eta < NOW()
        AND status NOT IN ('completed', 'receiving', 'cancelled')
        AND NOT EXISTS (
          SELECT 1 FROM notifications n 
          WHERE n.entity_id = shipment_id 
            AND n.type = 'late_shipment'
            AND n.created_at > NOW() - INTERVAL '4 hours'
        )
    `, [t]);

        for (const s of late) {
            await sendNotification(t, {
                type: 'late_shipment',
                severity: 'warning',
                title: 'Late Shipment',
                message: `Shipment ${s.shipment_id} is past ETA`,
                entity_type: 'shipment',
                entity_id: s.shipment_id,
                action_url: `/control-tower`
            });
            alerts.push(`late:${s.shipment_id}`);
        }

        // Check for low confidence inventory
        const lowConf = await q(`
      SELECT sku_code, location_key, confidence
      FROM inventory_onhand
      WHERE tenant_id = $1 AND confidence < 0.5
      LIMIT 5
    `, [t]);

        if (lowConf.length > 0) {
            await sendNotification(t, {
                type: 'low_confidence',
                severity: 'info',
                title: 'Low Confidence Positions',
                message: `${lowConf.length} inventory positions have low confidence and need verification`,
                entity_type: 'inventory',
                entity_id: 'batch',
                action_url: '/inventory?low_confidence=true'
            });
            alerts.push(`low_confidence:${lowConf.length}`);
        }

        res.json({ ok: true, result: { alerts_sent: alerts.length, alerts } });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

/**
 * Send notification and trigger n8n webhook
 */
async function sendNotification(tenantId: string, payload: NotificationPayload): Promise<{ notification_id: string; webhook_sent: boolean }> {
    const notificationId = `NOTIF-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    // Store in database
    await q(`
    INSERT INTO notifications 
    (notification_id, tenant_id, type, severity, title, message, entity_type, entity_id, action_url, data)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `, [notificationId, tenantId, payload.type, payload.severity, payload.title, payload.message,
        payload.entity_type, payload.entity_id, payload.action_url, payload.data ? JSON.stringify(payload.data) : null]);

    // Send to n8n webhook if configured
    let webhookSent = false;
    if (cfg.n8nWebhookUrl) {
        try {
            const webhookPayload = {
                ...payload,
                notification_type: 'notification',
                notification_id: notificationId,
                tenant_id: tenantId,
                timestamp: new Date().toISOString()
            };

            await fetch(cfg.n8nWebhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(webhookPayload)
            });
            webhookSent = true;
        } catch (e) {
            console.error('Failed to send webhook notification:', e);
        }
    }

    return { notification_id: notificationId, webhook_sent: webhookSent };
}

export default router;

// Exports for use by other modules
export { sendNotification };
