import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { getSql } from "./db.js";
import { HttpError, parseCookies } from "./http.js";

const COOKIE = "veltask_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error("JWT_SECRET must be set to a random string of at least 32 characters");
  return new TextEncoder().encode(s);
}

export const hashPassword = (pw) => bcrypt.hash(pw, 10);
export const checkPassword = (pw, hash) => bcrypt.compare(pw, hash);

export async function issueSession(res, userId) {
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());
  const secure = process.env.VERCEL || process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${MAX_AGE}${secure}`);
}

export function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}

/** Returns the signed-in user's id, or throws 401. */
export async function requireUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) throw new HttpError(401, "Please sign in.");
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub) throw new Error("no sub");
    return payload.sub;
  } catch {
    throw new HttpError(401, "Your session has expired. Please sign in again.");
  }
}

// ---- one-time email tokens (verify / reset) ----
const sha = (t) => createHash("sha256").update(t).digest("hex");

export async function createToken(userId, kind, ttlMinutes) {
  const sql = getSql();
  const token = randomBytes(32).toString("hex");
  await sql`DELETE FROM auth_tokens WHERE user_id = ${userId} AND kind = ${kind}`;
  await sql`
    INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at)
    VALUES (${sha(token)}, ${userId}, ${kind}, now() + (${ttlMinutes} * interval '1 minute'))`;
  return token;
}

/** Validates and consumes a token. Returns the user id or null. */
export async function consumeToken(token, kind) {
  if (typeof token !== "string" || token.length < 20) return null;
  const sql = getSql();
  const rows = await sql`
    DELETE FROM auth_tokens
    WHERE token_hash = ${sha(token)} AND kind = ${kind} AND expires_at > now()
    RETURNING user_id`;
  return rows[0]?.user_id || null;
}
