// src/middleware/auth.ts
// Enhanced Authentication Middleware

import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { cfg } from "../config.js";

export interface AuthenticatedUser {
    id: string;
    email: string;
    role: string;
    tenantId: string;
}

/**
 * JWT Authentication Middleware
 * 
 * Verifies Bearer token and attaches user to request.
 * Supports both Supabase JWT and custom JWT tokens.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction) {
    // Skip for public endpoints
    const publicPaths = ['/api/health', '/api/auth/login', '/api/auth/register'];
    if (publicPaths.some(p => req.path.startsWith(p))) {
        return next();
    }

    const authHeader = req.headers.authorization;

    // Check for Bearer token
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        // Check for development mode bypass
        if (!cfg.isProduction && req.headers['x-dev-bypass'] === 'true') {
            (req as any).user = {
                id: 'dev-user',
                email: 'dev@nyx.local',
                role: 'admin',
                tenantId: 'demo'
            };
            return next();
        }

        return res.status(401).json({
            ok: false,
            error: 'Missing or invalid authorization header',
            code: 'MISSING_TOKEN'
        });
    }

    const token = authHeader.split(" ")[1];

    try {
        // Verify token
        const decoded = jwt.verify(token, cfg.jwtSecret) as any;

        // Extract user info (supports multiple JWT formats)
        const user: AuthenticatedUser = {
            id: decoded.sub || decoded.user_id || decoded.id,
            email: decoded.email || decoded.user_email || 'unknown',
            role: decoded.role || decoded.user_role || 'operator',
            tenantId: decoded.tenant_id || decoded.app_metadata?.tenant_id || 'demo'
        };

        // Attach to request
        (req as any).user = user;

        next();
    } catch (err: any) {
        console.error("[Auth] Token verification failed:", err.message);

        // Distinguish between expired and invalid tokens
        if (err.name === 'TokenExpiredError') {
            return res.status(401).json({
                ok: false,
                error: 'Token has expired',
                code: 'TOKEN_EXPIRED'
            });
        }

        return res.status(403).json({
            ok: false,
            error: 'Invalid token',
            code: 'INVALID_TOKEN'
        });
    }
}

/**
 * Get user from request
 */
export function getUser(req: Request): AuthenticatedUser | null {
    return (req as any).user || null;
}

/**
 * Get user ID from request
 */
export function getUserId(req: Request): string {
    return (req as any).user?.id || 'anonymous';
}

/**
 * Get user email from request
 */
export function getUserEmail(req: Request): string {
    return (req as any).user?.email || 'anonymous';
}

/**
 * Get tenant ID from request
 */
export function getTenantId(req: Request): string {
    return (req as any).user?.tenantId || 'demo';
}

/**
 * Get user role from request
 */
export function getUserRole(req: Request): string {
    return (req as any).user?.role || 'operator';
}

/**
 * Generate JWT token for a user
 */
export function generateToken(user: Partial<AuthenticatedUser>, expiresIn: string = '24h'): string {
    return jwt.sign(
        {
            sub: user.id,
            email: user.email,
            role: user.role,
            tenant_id: user.tenantId,
            iat: Math.floor(Date.now() / 1000)
        },
        cfg.jwtSecret,
        { expiresIn } as jwt.SignOptions
    );
}

export default authMiddleware;
