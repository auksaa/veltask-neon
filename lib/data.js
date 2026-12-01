import { getSql, camel, camelAll } from "./db.js";

export function profileFromRow(u) {
  return {
    id: u.id,
    displayName: u.display_name,
    email: u.email,
    university: u.university,
    department: u.department,
    matricId: u.matric_id,
    photoURL: u.photo_url,
    theme: u.theme,
    emailVerified: u.email_verified,
    isDemo: u.is_demo,
    role: u.role || "user",
    reminders: { threeDays: u.remind_3d, oneDay: u.remind_1d, deadlineDay: u.remind_0d }
  };
}

export async function getUserRow(userId) {
  const rows = await getSql()`SELECT * FROM users WHERE id = ${userId}`;
  return rows[0] || null;
}

/** Everything the UI needs for this user, in the same shape the old Firestore listeners produced. */
export async function bootstrap(userId) {
  const sql = getSql();

  const [users, assignments, groups, members, groupAssignments, tasks, history, evidence, activities, notifications] =
    await Promise.all([
      sql`SELECT * FROM users WHERE id = ${userId}`,
      sql`SELECT id, course_code, course_name, title, description, deadline, priority, status, created_at, updated_at
          FROM assignments WHERE user_id = ${userId} ORDER BY deadline ASC`,
      sql`SELECT g.id, g.name, g.course, g.description, g.invite_code, g.created_by, g.created_at
          FROM groups g JOIN group_members m ON m.group_id = g.id
          WHERE m.user_id = ${userId} ORDER BY g.created_at DESC`,
      sql`SELECT gm.group_id, u.id AS uid, u.display_name AS name, u.email, u.university
          FROM group_members gm JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY gm.joined_at ASC`,
      sql`SELECT id, group_id, title, description, deadline, created_by, created_at
          FROM group_assignments
          WHERE group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY created_at DESC`,
      sql`SELECT t.id, t.group_id, t.group_assignment_id, t.title, t.assignee_id, u.display_name AS assignee_name,
                 t.deadline, t.status, t.created_at
          FROM group_tasks t JOIN users u ON u.id = t.assignee_id
          WHERE t.group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY t.created_at DESC`,
      sql`SELECT h.task_id, h.action, h.actor_name AS actor, h.created_at AS timestamp
          FROM task_history h JOIN group_tasks t ON t.id = h.task_id
          WHERE t.group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY h.created_at ASC`,
      sql`SELECT id, task_id, group_id, note, url, file_name, uploaded_by AS uploaded_by_id, uploaded_by_name, created_at
          FROM evidence
          WHERE group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY created_at DESC`,
      sql`SELECT id, group_id, actor_name, text, category, created_at
          FROM activities
          WHERE user_id = ${userId}
             OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
          ORDER BY created_at DESC LIMIT 25`,
      sql`SELECT id, title, message, category, read, created_at
          FROM notifications WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 100`
    ]);

  if (!users[0]) return null;

  const membersByGroup = new Map();
  for (const m of members) {
    if (!membersByGroup.has(m.group_id)) membersByGroup.set(m.group_id, []);
    membersByGroup.get(m.group_id).push({ uid: m.uid, name: m.name, email: m.email, university: m.university });
  }

  const historyByTask = new Map();
  for (const h of history) {
    if (!historyByTask.has(h.task_id)) historyByTask.set(h.task_id, []);
    historyByTask.get(h.task_id).push({
      action: h.action,
      actor: h.actor,
      timestamp: h.timestamp instanceof Date ? h.timestamp.toISOString() : h.timestamp
    });
  }

  return {
    profile: profileFromRow(users[0]),
    assignments: camelAll(assignments),
    groups: groups.map((g) => {
      const list = membersByGroup.get(g.id) || [];
      return { ...camel(g), members: list, memberIds: list.map((m) => m.uid) };
    }),
    groupAssignments: camelAll(groupAssignments),
    groupTasks: tasks.map((t) => ({ ...camel(t), history: historyByTask.get(t.id) || [] })),
    evidenceList: camelAll(evidence),
    activities: camelAll(activities),
    notifications: camelAll(notifications)
  };
}

export async function logActivity({ userId, groupId = null, actorName, text, category = "general" }) {
  await getSql()`
    INSERT INTO activities (user_id, group_id, actor_name, text, category)
    VALUES (${userId}, ${groupId}, ${actorName}, ${text}, ${category})`;
}

export async function pushNotification(userId, title, message, category = "deadline", dedupeKey = null) {
  const rows = await getSql()`
    INSERT INTO notifications (user_id, title, message, category, dedupe_key)
    VALUES (${userId}, ${title}, ${message}, ${category}, ${dedupeKey})
    ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`;
  return rows.length > 0;
}

export async function isGroupMember(groupId, userId) {
  const rows = await getSql()`SELECT 1 FROM group_members WHERE group_id = ${groupId} AND user_id = ${userId}`;
  return rows.length > 0;
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateInviteCode() {
  let code = "";
  for (let i = 0; i < 6; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return code;
}
