import { getSql } from "./db.js";
import { pushNotification } from "./data.js";

const TZ = process.env.REMINDER_TZ || "Africa/Lagos";

const LABELS = {
  3: ["Deadline in 3 Days", "is due in 3 days", "remind_3d"],
  1: ["Deadline Tomorrow (1 Day Left)", "is due tomorrow", "remind_1d"],
  0: ["Deadline Today!", "is due today", "remind_0d"]
};

const fmt = (d) =>
  new Date(d).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Creates 3-day / 1-day / same-day reminder notifications.
 * Pass a userId to scan one user (the "Scan Deadlines" button) or nothing to scan everyone (cron).
 * Duplicates are prevented by the unique (user_id, dedupe_key) index.
 */
export async function generateReminders(userId = null) {
  const sql = getSql();

  const personal = await sql`
    SELECT a.id, a.title, a.course_code, a.deadline, a.user_id AS uid,
           u.remind_3d, u.remind_1d, u.remind_0d,
           ((a.deadline AT TIME ZONE ${TZ})::date - (now() AT TIME ZONE ${TZ})::date) AS days_left
    FROM assignments a JOIN users u ON u.id = a.user_id
    WHERE a.status <> 'Done' AND a.deadline >= now() AND a.deadline < now() + interval '5 days'
      AND (${userId}::uuid IS NULL OR a.user_id = ${userId}::uuid)`;

  const group = await sql`
    SELECT t.id, t.title, t.deadline, t.assignee_id AS uid,
           u.remind_3d, u.remind_1d, u.remind_0d,
           ((t.deadline AT TIME ZONE ${TZ})::date - (now() AT TIME ZONE ${TZ})::date) AS days_left
    FROM group_tasks t JOIN users u ON u.id = t.assignee_id
    WHERE t.status <> 'Done' AND t.deadline >= now() AND t.deadline < now() + interval '5 days'
      AND (${userId}::uuid IS NULL OR t.assignee_id = ${userId}::uuid)`;

  const items = [
    ...personal.map((r) => ({ ...r, kind: "a", label: `${r.course_code} ${r.title}`.trim() })),
    ...group.map((r) => ({ ...r, kind: "g", label: `Group Task: ${r.title}` }))
  ];

  let created = 0;
  for (const it of items) {
    const days = Number(it.days_left);
    const cfg = LABELS[days];
    if (!cfg || it[cfg[2]] === false) continue;
    const inserted = await pushNotification(
      it.uid,
      cfg[0],
      `"${it.label}" ${cfg[1]} (${fmt(it.deadline)}).`,
      "deadline",
      `rem_${days}d_${it.kind}_${it.id}`
    );
    if (inserted) created++;
  }
  return { checked: items.length, created };
}
