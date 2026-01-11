import { Router } from "express";
import { assertIntranet, tenant, user, role } from "../auth.js";

const router = Router();

// GET /api/auth/me - Verify session
router.get("/me", (req: any, res: any) => {
    try {
        //If middleware passes, we are good
        if (req.headers['x-user-id']) {
            return res.json({
                ok: true,
                user: {
                    id: req.headers['x-user-id'],
                    tenant: req.headers['x-tenant-id'] || 'demo',
                    role: req.headers['x-role'] || 'user'
                }
            });
        }
        // If logic reaches here without error (assertIntranet usually throws), we are anon?
        res.json({ ok: false, error: "Not authenticated" });
    } catch (e: any) {
        res.status(401).json({ ok: false, error: e.message });
    }
});

// POST /api/auth/login - Mock Login for Dev (if needed)
router.post("/login", (req: any, res: any) => {
    res.json({ ok: true, token: "mock_token", user: { id: "admin", role: "admin" } });
});

export default router;
