import { neon } from "@neondatabase/serverless";

let _sql;
export function getSql() {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured");
    _sql = neon(process.env.DATABASE_URL);
  }
  return _sql;
}

const toCamel = (k) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

/** snake_case row -> camelCase object (Dates become ISO strings). */
export function camel(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[toCamel(k)] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

export const camelAll = (rows) => rows.map(camel);

export const isUuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
