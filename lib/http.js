export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readRaw(req, limitBytes = 4 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw new HttpError(413, "Request body too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req) {
  const buf = await readRaw(req, 1024 * 1024);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON body.");
  }
}

export function send(res, status, body, headers = {}) {
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (!res.getHeader("Content-Type")) res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function appUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "https";
  return `${proto}://${host}`;
}

export const requireString = (v, name, max = 2000) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new HttpError(400, `${name} is required.`);
  if (s.length > max) throw new HttpError(400, `${name} is too long.`);
  return s;
};

export const optionalString = (v, max = 2000) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw new HttpError(400, "A field is too long.");
  return s;
};

export function requireDate(v, name) {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new HttpError(400, `${name} must be a valid date.`);
  return d.toISOString();
}

export function oneOf(v, allowed, name) {
  if (!allowed.includes(v)) throw new HttpError(400, `${name} must be one of: ${allowed.join(", ")}.`);
  return v;
}
