import { handle } from "../lib/routes.js";

// One serverless function serves every /api/* route (keeps you under Vercel's Hobby function limit).
export default function handler(req, res) {
  return handle(req, res);
}
