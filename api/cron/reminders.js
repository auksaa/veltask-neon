import { generateReminders } from "../../lib/reminders.js";

// Called daily by Vercel Cron (see vercel.json). Replaces the Firebase scheduled function.
export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    res.statusCode = 401;
    return res.end("Unauthorized");
  }
  try {
    const result = await generateReminders(null);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, ...result }));
  } catch (err) {
    console.error("cron reminders failed", err);
    res.statusCode = 500;
    res.end("Failed");
  }
}
