import pg from "pg";
import { cfg } from "./config.js";

export const pool = new pg.Pool({ connectionString: cfg.pgUrl });
export const db = pool;

export async function withTx<T>(fn: (c: pg.PoolClient) => Promise<T>) {
    const c = await pool.connect();
    try {
        await c.query("begin");
        const out = await fn(c);
        await c.query("commit");
        return out;
    } catch (e) {
        await c.query("rollback");
        throw e;
    } finally {
        c.release();
    }
}

export async function q<T = any>(sql: string, params: any[] = []) {
    const c = await pool.connect();
    try {
        const r = await c.query(sql, params);
        return r.rows as T[];
    } finally {
        c.release();
    }
}
