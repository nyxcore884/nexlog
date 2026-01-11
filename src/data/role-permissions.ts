// src/data/role-permissions.ts
// RBAC Permission Matrix for NYX Platform

export type Role = 'operator' | 'supervisor' | 'admin' | 'system';

export interface Permission {
    path: string;      // Route path pattern (supports wildcards)
    methods: string[]; // HTTP methods allowed
}

/**
 * Permission Matrix
 * Maps roles to their allowed API paths and methods
 */
export const permissionMatrix: Record<Role, Permission[]> = {
    // Operator: Basic scan and detection access
    operator: [
        { path: '/api/health', methods: ['GET'] },
        { path: '/api/me', methods: ['GET'] },
        { path: '/api/scan/*', methods: ['GET', 'POST'] },
        { path: '/api/scans/*', methods: ['GET', 'POST'] },
        { path: '/api/detections/*', methods: ['GET', 'POST'] },
        { path: '/api/evidence/*', methods: ['GET', 'POST'] },
        { path: '/api/inventory', methods: ['GET'] },
        { path: '/api/inventory/*', methods: ['GET'] },
        { path: '/api/drones', methods: ['GET'] },
        { path: '/api/drones/*', methods: ['GET'] },
    ],

    // Supervisor: Operator + approvals + reconciliation
    supervisor: [
        { path: '/api/health', methods: ['GET'] },
        { path: '/api/me', methods: ['GET'] },
        { path: '/api/scan/*', methods: ['GET', 'POST'] },
        { path: '/api/scans/*', methods: ['GET', 'POST'] },
        { path: '/api/detections/*', methods: ['GET', 'POST'] },
        { path: '/api/evidence/*', methods: ['GET', 'POST'] },
        { path: '/api/inventory', methods: ['GET'] },
        { path: '/api/inventory/*', methods: ['GET'] },
        { path: '/api/drones', methods: ['GET'] },
        { path: '/api/drones/*', methods: ['GET'] },
        // Supervisor-specific
        { path: '/api/mismatches', methods: ['GET'] },
        { path: '/api/mismatches/*', methods: ['GET', 'POST', 'PUT'] },
        { path: '/api/reconcile/*', methods: ['GET', 'POST'] },
        { path: '/api/proposals/*', methods: ['GET', 'POST', 'PUT'] },
        { path: '/api/approvals/*', methods: ['GET', 'POST'] },
        { path: '/api/analytics/*', methods: ['GET'] },
        { path: '/api/reports/*', methods: ['GET'] },
    ],

    // Admin: Full access
    admin: [
        { path: '/api/*', methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] },
    ],

    // System: Internal service-to-service calls
    system: [
        { path: '/api/*', methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] },
        { path: '/internal/*', methods: ['GET', 'POST'] },
    ],
};

/**
 * Check if a role has permission for a given path and method
 */
export function hasPermission(role: Role, path: string, method: string): boolean {
    const permissions = permissionMatrix[role];
    if (!permissions) return false;

    return permissions.some(perm => {
        const methodAllowed = perm.methods.includes(method.toUpperCase());
        const pathMatches = matchPath(perm.path, path);
        return methodAllowed && pathMatches;
    });
}

/**
 * Match a path pattern against an actual path
 * Supports wildcards: * (single segment) and ** (multiple segments)
 */
function matchPath(pattern: string, path: string): boolean {
    // Exact match
    if (pattern === path) return true;

    // Wildcard patterns
    if (pattern.endsWith('/*')) {
        const prefix = pattern.slice(0, -2);
        return path.startsWith(prefix);
    }

    if (pattern.endsWith('/**')) {
        const prefix = pattern.slice(0, -3);
        return path.startsWith(prefix);
    }

    // Parameter patterns like /api/users/:id
    const patternParts = pattern.split('/');
    const pathParts = path.split('/');

    if (patternParts.length !== pathParts.length) return false;

    return patternParts.every((part, i) => {
        if (part.startsWith(':')) return true; // Parameter match
        if (part === '*') return true;         // Single wildcard
        return part === pathParts[i];
    });
}

/**
 * Get all permissions for a role
 */
export function getPermissionsForRole(role: Role): Permission[] {
    return permissionMatrix[role] || [];
}

/**
 * Normalize role string to Role type
 */
export function normalizeRole(roleStr: string): Role {
    const normalized = roleStr.toLowerCase();
    if (normalized === 'operator' || normalized === 'user') return 'operator';
    if (normalized === 'supervisor' || normalized === 'manager') return 'supervisor';
    if (normalized === 'admin' || normalized === 'administrator') return 'admin';
    if (normalized === 'system' || normalized === 'service') return 'system';
    return 'operator'; // Default to least privilege
}
