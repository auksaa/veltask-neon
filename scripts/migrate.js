// Usage: DATABASE_URL=postgres://... npm run migrate
// Applies db/schema.sql, then creates the admin account if it does not exist yet.
//   ADMIN_EMAIL    (default: admin@veltask.app)
//   ADMIN_PASSWORD (default: a random one, printed once below)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import bcrypt from "bcryptjs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Copy it from the Neon dashboard (Connection string).");
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, "..", "db", "schema.sql"), "utf8");
const sql = neon(url);

// The schema contains only plain statements, so splitting on ";" is safe.
const statements = schema
  .split(/;\s*(?:\r?\n|$)/)
  .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);

for (const stmt of statements) {
  await sql.query(stmt);
}
console.log(`Schema applied: ${statements.length} statements.`);

// ---- admin account ----
const adminEmail = (process.env.ADMIN_EMAIL || "admin@veltask.app").trim().toLowerCase();
const existing = await sql`SELECT id, role FROM users WHERE lower(email) = ${adminEmail}`;

if (existing[0]) {
  if (existing[0].role !== "admin") {
    await sql`UPDATE users SET role = 'admin', email_verified = true WHERE id = ${existing[0].id}`;
    console.log(`Existing account ${adminEmail} promoted to admin.`);
  } else {
    console.log(`Admin account ${adminEmail} already exists.`);
  }
} else {
  const generated = !process.env.ADMIN_PASSWORD;
  const password = process.env.ADMIN_PASSWORD || randomBytes(9).toString("base64url");
  if (password.length < 8) {
    console.error("ADMIN_PASSWORD must be at least 8 characters.");
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, 10);
  await sql`
    INSERT INTO users (email, password_hash, display_name, university, department, email_verified, role)
    VALUES (${adminEmail}, ${hash}, 'Veltask Admin', 'Veltask', 'Administration', true, 'admin')`;
  console.log("\nAdmin account created:");
  console.log(`  Email:    ${adminEmail}`);
  console.log(`  Password: ${password}${generated ? "   <- generated, save it now (shown only once)" : ""}\n`);
}
