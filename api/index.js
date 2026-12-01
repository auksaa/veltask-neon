import { handle } from "../lib/routes.js";

// One serverless function serves every /api/* route (keeps you under Vercel's Hobby function limit).
// vercel.json rewrites /api/:path* to /api/index?__p=:path*, so nested routes like
// /api/auth/register always reach this function.
export default function handler(req, res) {
  return handle(req, res);
}
