import type { Request } from "express";
import jwt from "jsonwebtoken";

// Use the secret from .env
const JWT_SECRET = process.env.SUPABASE_JWT_SECRET || "fallback_secret_only_for_dev";

export function assertAuth(req: Request) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        const e: any = new Error("MISSING_TOKEN");
        e.statusCode = 401;
        throw e;
    }

    const token = authHeader.split(" ")[1];

    try {
        // Verify the token was signed by Supabase
        // Note: If project uses ECC (P-256), this fails without the Public Key.
        // However, for standard HS256 projects or legacy secrets, this works.
        const decoded = jwt.verify(token, JWT_SECRET) as any;

        // Attach user identity to request for other routes to use
        (req as any).user = {
            id: decoded.sub,
            email: decoded.email,
            role: decoded.role || 'authenticated'
        };

    } catch (err: any) {
        console.error("Auth Failed:", err.message);
        const e: any = new Error("INVALID_TOKEN");
        e.statusCode = 403;
        throw e;
    }
}

export function user(req: Request) {
    return (req as any).user?.email || "anonymous";
}

// Helper to get tenant
export function tenant(req: Request) {
    // In a real multi-tenant app, this comes from the JWT.
    // For now, we default to 'demo' or read the header if we trusted it (which we don't for security, but legacy might need it)
    return 'demo';
}

// Legacy Intranet Check - We enforce Auth now, so this can be less strict or just a pass-through
// unless we still want IP restriction.
export function assertIntranet(req: Request) {
    // If authenticated via JWT, we trust them. 
    // If you want to enforce IP restrictions (Intranet only), add logic here.
    // For now, JWT is enough security.
    return;
}

// Helper to get user role
export function role(req: Request) {
    return (req as any).user?.role || "admin";
}
