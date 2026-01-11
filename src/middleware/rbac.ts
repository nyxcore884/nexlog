// src/middleware/rbac.ts
// Role-Based Access Control Middleware

import { Request, Response, NextFunction } from "express";
import { hasPermission, normalizeRole, Role } from "../data/role-permissions.js";

/**
 * RBAC Middleware
 * Checks if the authenticated user has permission to access the route
 */
export function rbacMiddleware(req: Request, res: Response, next: NextFunction) {
    // Get user from request (set by authMiddleware)
    const user = (req as any).user;

    if (!user) {
        // No user = public route or auth middleware not applied
        return next();
    }

    const userRole = normalizeRole(user.role || 'operator');
    const method = req.method;
    const path = req.path;

    // Check permission
    if (hasPermission(userRole, path, method)) {
        return next();
    }

    // Permission denied
    console.warn(`[RBAC] Access denied: ${user.email} (${userRole}) -> ${method} ${path}`);

    return res.status(403).json({
        ok: false,
        error: 'Insufficient permissions',
        code: 'FORBIDDEN',
        required_role: getRequiredRole(path),
    });
}

/**
 * Determine the minimum required role for a path
 */
function getRequiredRole(path: string): string {
    if (path.startsWith('/api/admin')) return 'admin';
    if (path.startsWith('/api/mismatches') || path.startsWith('/api/reconcile')) return 'supervisor';
    if (path.startsWith('/api/proposals') || path.startsWith('/api/approvals')) return 'supervisor';
    return 'operator';
}

/**
 * Factory to create a middleware that requires a specific role
 */
export function requireRole(...roles: Role[]) {
    return (req: Request, res: Response, next: NextFunction) => {
        const user = (req as any).user;

        if (!user) {
            return res.status(401).json({
                ok: false,
                error: 'Authentication required',
                code: 'UNAUTHORIZED'
            });
        }

        const userRole = normalizeRole(user.role || 'operator');

        if (roles.includes(userRole)) {
            return next();
        }

        return res.status(403).json({
            ok: false,
            error: `Requires one of: ${roles.join(', ')}`,
            code: 'FORBIDDEN'
        });
    };
}

export default rbacMiddleware;
