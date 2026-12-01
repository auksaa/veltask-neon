import { randomBytes, randomUUID } from "node:crypto";
import { put } from "@vercel/blob";
import { getSql, isUuid } from "./db.js";
import {
  HttpError, readJson, readRaw, send, appUrl,
  requireString, optionalString, requireDate, oneOf
} from "./http.js";
import {
  hashPassword, checkPassword, issueSession, clearSession, requireUser, createToken, consumeToken
} from "./auth.js";
import { sendEmail, verifyEmailTemplate, resetEmailTemplate } from "./email.js";
import {
  bootstrap, profileFromRow, getUserRow, logActivity, pushNotification, isGroupMember, generateInviteCode
} from "./data.js";
import { generateReminders } from "./reminders.js";

const STATUSES = ["Not Started", "In Progress", "Done"];
const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

function checkId(id, name = "id") {
  if (!isUuid(id)) throw new HttpError(400, `Invalid ${name}.`);
  return id;
}

async function sendVerification(req, user) {
  const token = await createToken(user.id, "verify", 60 * 24);
  const link = `${appUrl(req)}/api/auth/verify?token=${token}`;
  return sendEmail({ to: user.email, subject: "Verify your Veltask email", html: verifyEmailTemplate(link) });
}

// ===================================================================
// AUTH
// ===================================================================
async function register(req, res) {
  const b = await readJson(req);
  const name = requireString(b.name, "Full name", 120);
  const email = requireString(b.email, "Email", 254).toLowerCase();
  const university = requireString(b.university, "University", 160);
  const department = optionalString(b.department, 160);
  const matricId = optionalString(b.matricId, 60);
  const password = typeof b.password === "string" ? b.password : "";
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters.`);

  const sql = getSql();
  const exists = await sql`SELECT 1 FROM users WHERE lower(email) = ${email}`;
  if (exists.length) throw new HttpError(409, "An account with this email already exists.");

  const hash = await hashPassword(password);
  const rows = await sql`
    INSERT INTO users (email, password_hash, display_name, matric_id, university, department)
    VALUES (${email}, ${hash}, ${name}, ${matricId}, ${university}, ${department})
    RETURNING *`;
  const user = rows[0];
  await issueSession(res, user.id);
  sendVerification(req, user).catch((e) => console.error("verification email failed", e));
  send(res, 201, { profile: profileFromRow(user) });
}

const DUMMY_HASH = "$2a$10$CwTycUXWue0Thq9StjUM0uJ8gXj7bJ7mJ0yq1y9m0B7wQ0u3pB1eK";

async function login(req, res) {
  const b = await readJson(req);
  const email = requireString(b.email, "Email", 254).toLowerCase();
  const password = typeof b.password === "string" ? b.password : "";
  const rows = await getSql()`SELECT * FROM users WHERE lower(email) = ${email}`;
  const user = rows[0];
  const ok = await checkPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Incorrect email or password.");
  await issueSession(res, user.id);
  send(res, 200, { profile: profileFromRow(user) });
}

async function logout(req, res) {
  clearSession(res);
  send(res, 200, { ok: true });
}

async function forgot(req, res) {
  const b = await readJson(req);
  const email = requireString(b.email, "Email", 254).toLowerCase();
  const rows = await getSql()`SELECT id, email FROM users WHERE lower(email) = ${email} AND is_demo = false`;
  if (rows[0]) {
    const token = await createToken(rows[0].id, "reset", 60);
    const link = `${appUrl(req)}/?reset=${token}`;
    await sendEmail({ to: rows[0].email, subject: "Reset your Veltask password", html: resetEmailTemplate(link) });
  }
  // Same response either way so emails can't be enumerated.
  send(res, 200, { ok: true });
}

async function resetPassword(req, res) {
  const b = await readJson(req);
  const password = typeof b.password === "string" ? b.password : "";
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters.`);
  const userId = await consumeToken(b.token, "reset");
  if (!userId) throw new HttpError(400, "This reset link is invalid or has expired.");
  await getSql()`UPDATE users SET password_hash = ${await hashPassword(password)} WHERE id = ${userId}`;
  send(res, 200, { ok: true });
}

async function verifyEmail(req, res) {
  const token = new URL(req.url, "http://x").searchParams.get("token");
  const userId = await consumeToken(token, "verify");
  if (userId) await getSql()`UPDATE users SET email_verified = true WHERE id = ${userId}`;
  res.statusCode = 302;
  res.setHeader("Location", userId ? "/?verified=1" : "/?verified=0");
  res.end();
}

async function resendVerification(req, res) {
  const user = await getUserRow(await requireUser(req));
  if (!user) throw new HttpError(401, "Please sign in.");
  if (user.email_verified) return send(res, 200, { ok: true, alreadyVerified: true });
  await sendVerification(req, user);
  send(res, 200, { ok: true });
}

async function changePassword(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const next = typeof b.newPassword === "string" ? b.newPassword : "";
  if (next.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters.`);
  const user = await getUserRow(userId);
  if (user.is_demo) throw new HttpError(403, "Password changes are disabled for the evaluator account.");
  if (!(await checkPassword(typeof b.currentPassword === "string" ? b.currentPassword : "", user.password_hash))) {
    throw new HttpError(403, "Current password is incorrect.");
  }
  await getSql()`UPDATE users SET password_hash = ${await hashPassword(next)} WHERE id = ${userId}`;
  send(res, 200, { ok: true });
}

async function demo(req, res) {
  const sql = getSql();
  await sql`DELETE FROM users WHERE is_demo = true AND created_at < now() - interval '7 days'`;
  const pw = await hashPassword(randomBytes(16).toString("hex"));
  const rows = await sql`
    INSERT INTO users (email, password_hash, display_name, matric_id, university, department, email_verified, is_demo)
    VALUES (${`demo-${randomBytes(6).toString("hex")}@demo.veltask.local`}, ${pw}, 'Zainab Musa', 'SWE/2022/108',
            'Bayero University Kano', 'Software Engineering', true, true)
    RETURNING *`;
  await issueSession(res, rows[0].id);
  send(res, 201, { profile: profileFromRow(rows[0]) });
}

// ===================================================================
// BOOTSTRAP / PROFILE
// ===================================================================
async function getBootstrap(req, res) {
  const data = await bootstrap(await requireUser(req));
  if (!data) {
    clearSession(res);
    throw new HttpError(401, "Account not found. Please sign in again.");
  }
  send(res, 200, data);
}

async function patchProfile(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const u = await getUserRow(userId);
  const next = {
    display_name: b.displayName !== undefined ? requireString(b.displayName, "Name", 120) : u.display_name,
    matric_id: b.matricId !== undefined ? optionalString(b.matricId, 60) : u.matric_id,
    university: b.university !== undefined ? requireString(b.university, "University", 160) : u.university,
    department: b.department !== undefined ? optionalString(b.department, 160) : u.department,
    photo_url: b.photoURL !== undefined ? optionalString(b.photoURL, 2000) : u.photo_url,
    theme: b.theme !== undefined ? oneOf(b.theme, ["light", "dark"], "theme") : u.theme,
    remind_3d: b.reminders?.threeDays ?? u.remind_3d,
    remind_1d: b.reminders?.oneDay ?? u.remind_1d,
    remind_0d: b.reminders?.deadlineDay ?? u.remind_0d
  };
  const rows = await getSql()`
    UPDATE users SET display_name = ${next.display_name}, matric_id = ${next.matric_id},
      university = ${next.university}, department = ${next.department}, photo_url = ${next.photo_url},
      theme = ${next.theme}, remind_3d = ${next.remind_3d}, remind_1d = ${next.remind_1d}, remind_0d = ${next.remind_0d}
    WHERE id = ${userId} RETURNING *`;
  send(res, 200, { profile: profileFromRow(rows[0]) });
}

// ===================================================================
// PERSONAL ASSIGNMENTS
// ===================================================================
async function createAssignment(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const courseCode = requireString(b.courseCode, "Course code", 30).toUpperCase();
  const courseName = requireString(b.courseName, "Course name", 160);
  const title = requireString(b.title, "Title", 200);
  const description = optionalString(b.description, 4000);
  const deadline = requireDate(b.deadline, "Deadline");
  const priority = oneOf(b.priority || "Medium", PRIORITIES, "priority");
  const status = oneOf(b.status || "Not Started", STATUSES, "status");
  const sql = getSql();
  const rows = await sql`
    INSERT INTO assignments (user_id, course_code, course_name, title, description, deadline, priority, status)
    VALUES (${userId}, ${courseCode}, ${courseName}, ${title}, ${description}, ${deadline}, ${priority}, ${status})
    RETURNING id`;
  const me = await getUserRow(userId);
  await logActivity({ userId, actorName: me.display_name, text: `Created assignment "${title}" (${courseCode})`, category: "assignment" });
  send(res, 201, { id: rows[0].id });
}

async function updateAssignment(req, res, id) {
  const userId = await requireUser(req);
  checkId(id);
  const b = await readJson(req);
  const sql = getSql();
  const cur = (await sql`SELECT * FROM assignments WHERE id = ${id} AND user_id = ${userId}`)[0];
  if (!cur) throw new HttpError(404, "Assignment not found.");
  const n = {
    course_code: b.courseCode !== undefined ? requireString(b.courseCode, "Course code", 30).toUpperCase() : cur.course_code,
    course_name: b.courseName !== undefined ? requireString(b.courseName, "Course name", 160) : cur.course_name,
    title: b.title !== undefined ? requireString(b.title, "Title", 200) : cur.title,
    description: b.description !== undefined ? optionalString(b.description, 4000) : cur.description,
    deadline: b.deadline !== undefined ? requireDate(b.deadline, "Deadline") : cur.deadline.toISOString(),
    priority: b.priority !== undefined ? oneOf(b.priority, PRIORITIES, "priority") : cur.priority,
    status: b.status !== undefined ? oneOf(b.status, STATUSES, "status") : cur.status
  };
  await sql`
    UPDATE assignments SET course_code = ${n.course_code}, course_name = ${n.course_name}, title = ${n.title},
      description = ${n.description}, deadline = ${n.deadline}, priority = ${n.priority}, status = ${n.status},
      updated_at = now()
    WHERE id = ${id} AND user_id = ${userId}`;
  const me = await getUserRow(userId);
  const deadlineChanged = new Date(n.deadline).getTime() !== cur.deadline.getTime();
  if (deadlineChanged) {
    await logActivity({ userId, actorName: me.display_name, text: `Updated deadline for "${n.title}" (${n.course_code})`, category: "deadline" });
  } else if (n.status === "Done" && cur.status !== "Done") {
    await logActivity({ userId, actorName: me.display_name, text: `Completed assignment "${n.title}" (${n.course_code})`, category: "task" });
  }
  send(res, 200, { ok: true });
}

async function deleteAssignment(req, res, id) {
  const userId = await requireUser(req);
  checkId(id);
  const rows = await getSql()`DELETE FROM assignments WHERE id = ${id} AND user_id = ${userId} RETURNING title`;
  if (!rows[0]) throw new HttpError(404, "Assignment not found.");
  const me = await getUserRow(userId);
  await logActivity({ userId, actorName: me.display_name, text: `Deleted assignment "${rows[0].title}"`, category: "assignment" });
  send(res, 200, { ok: true });
}

// ===================================================================
// GROUPS
// ===================================================================
async function createGroup(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const name = requireString(b.name, "Group name", 120);
  const course = optionalString(b.course, 160);
  const description = requireString(b.description, "Group description", 2000);
  const sql = getSql();
  const me = await getUserRow(userId);

  for (let attempt = 0; attempt < 6; attempt++) {
    const id = randomUUID();
    const code = generateInviteCode();
    try {
      await sql.transaction([
        sql`INSERT INTO groups (id, name, course, description, invite_code, created_by)
            VALUES (${id}, ${name}, ${course}, ${description}, ${code}, ${userId})`,
        sql`INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${userId})`
      ]);
      await logActivity({ userId, groupId: id, actorName: me.display_name, text: `Created group "${name}" (Code: ${code})`, category: "group" });
      return send(res, 201, { id, inviteCode: code });
    } catch (err) {
      if (err?.code !== "23505") throw err; // retry only on invite-code collisions
    }
  }
  throw new HttpError(500, "Could not generate a unique invite code. Try again.");
}

async function joinGroup(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const code = requireString(b.code, "Invite code", 12).toUpperCase();
  const sql = getSql();
  const g = (await sql`SELECT id, name FROM groups WHERE invite_code = ${code}`)[0];
  if (!g) throw new HttpError(404, "No group found with that invitation code.");
  const ins = await sql`
    INSERT INTO group_members (group_id, user_id) VALUES (${g.id}, ${userId})
    ON CONFLICT DO NOTHING RETURNING user_id`;
  if (ins.length) {
    const me = await getUserRow(userId);
    await logActivity({ userId, groupId: g.id, actorName: me.display_name, text: `${me.display_name} joined group "${g.name}"`, category: "group" });
  }
  send(res, 200, { id: g.id, name: g.name, alreadyMember: ins.length === 0 });
}

async function createGroupAssignment(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const groupId = checkId(b.groupId, "groupId");
  if (!(await isGroupMember(groupId, userId))) throw new HttpError(403, "You are not a member of this group.");
  const title = requireString(b.title, "Title", 200);
  const description = optionalString(b.description, 4000);
  const deadline = requireDate(b.deadline, "Deadline");
  const rows = await getSql()`
    INSERT INTO group_assignments (group_id, title, description, deadline, created_by)
    VALUES (${groupId}, ${title}, ${description}, ${deadline}, ${userId}) RETURNING id`;
  const me = await getUserRow(userId);
  await logActivity({ userId, groupId, actorName: me.display_name, text: `Added group assignment "${title}"`, category: "assignment" });
  send(res, 201, { id: rows[0].id });
}

async function createGroupTask(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const gaId = checkId(b.groupAssignmentId, "groupAssignmentId");
  const assigneeId = checkId(b.assigneeId, "assigneeId");
  const title = requireString(b.title, "Task title", 200);
  const deadline = requireDate(b.deadline, "Deadline");
  const sql = getSql();

  const ga = (await sql`SELECT id, group_id FROM group_assignments WHERE id = ${gaId}`)[0];
  if (!ga) throw new HttpError(404, "Group assignment not found.");
  if (!(await isGroupMember(ga.group_id, userId))) throw new HttpError(403, "You are not a member of this group.");
  if (!(await isGroupMember(ga.group_id, assigneeId))) throw new HttpError(400, "Assignee must be a group member.");

  const [me, assignee] = await Promise.all([getUserRow(userId), getUserRow(assigneeId)]);
  const taskId = randomUUID();
  await sql.transaction([
    sql`INSERT INTO group_tasks (id, group_id, group_assignment_id, title, assignee_id, deadline)
        VALUES (${taskId}, ${ga.group_id}, ${gaId}, ${title}, ${assigneeId}, ${deadline})`,
    sql`INSERT INTO task_history (task_id, action, actor_name)
        VALUES (${taskId}, ${`Task assigned to ${assignee.display_name}`}, ${me.display_name})`
  ]);
  await logActivity({ userId, groupId: ga.group_id, actorName: me.display_name, text: `Assigned task "${title}" to ${assignee.display_name}`, category: "task" });
  if (assigneeId !== userId) {
    await pushNotification(assigneeId, "New Task Assigned", `You were assigned "${title}".`, "task");
  }
  send(res, 201, { id: taskId });
}

async function updateGroupTask(req, res, id) {
  const userId = await requireUser(req);
  checkId(id);
  const b = await readJson(req);
  const status = oneOf(b.status, STATUSES, "status");
  const sql = getSql();
  const t = (await sql`SELECT id, group_id, title, status FROM group_tasks WHERE id = ${id}`)[0];
  if (!t || !(await isGroupMember(t.group_id, userId))) throw new HttpError(404, "Task not found.");
  const me = await getUserRow(userId);
  await sql.transaction([
    sql`UPDATE group_tasks SET status = ${status} WHERE id = ${id}`,
    sql`INSERT INTO task_history (task_id, action, actor_name) VALUES (${id}, ${`Status changed to ${status}`}, ${me.display_name})`
  ]);
  if (status === "Done" && t.status !== "Done") {
    await logActivity({ userId, groupId: t.group_id, actorName: me.display_name, text: `Completed group task "${t.title}"`, category: "task" });
  }
  send(res, 200, { ok: true });
}

async function createEvidence(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const taskId = checkId(b.taskId, "taskId");
  const note = requireString(b.note, "Completion note", 1000);
  const url = optionalString(b.url, 2000);
  if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, "Link must start with http:// or https://");
  const fileName = optionalString(b.fileName, 255);
  const sql = getSql();
  const t = (await sql`SELECT id, group_id, title FROM group_tasks WHERE id = ${taskId}`)[0];
  if (!t || !(await isGroupMember(t.group_id, userId))) throw new HttpError(404, "Task not found.");
  const me = await getUserRow(userId);
  await sql.transaction([
    sql`INSERT INTO evidence (task_id, group_id, note, url, file_name, uploaded_by, uploaded_by_name)
        VALUES (${taskId}, ${t.group_id}, ${note}, ${url}, ${fileName}, ${userId}, ${me.display_name})`,
    sql`INSERT INTO task_history (task_id, action, actor_name)
        VALUES (${taskId}, ${`Evidence uploaded: ${note}`}, ${me.display_name})`
  ]);
  await logActivity({ userId, groupId: t.group_id, actorName: me.display_name, text: `Uploaded evidence for "${t.title}"`, category: "task" });
  send(res, 201, { ok: true });
}

// ===================================================================
// NOTIFICATIONS / REMINDERS
// ===================================================================
async function markRead(req, res) {
  const userId = await requireUser(req);
  const b = await readJson(req);
  const sql = getSql();
  if (Array.isArray(b.ids) && b.ids.length) {
    const ids = b.ids.filter(isUuid).slice(0, 200);
    await sql`UPDATE notifications SET read = true WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])`;
  } else {
    await sql`UPDATE notifications SET read = true WHERE user_id = ${userId}`;
  }
  send(res, 200, { ok: true });
}

async function scanReminders(req, res) {
  const userId = await requireUser(req);
  send(res, 200, await generateReminders(userId));
}

// ===================================================================
// FILE UPLOADS (Vercel Blob)
// ===================================================================
const MAX_UPLOAD = 4 * 1024 * 1024; // Vercel serverless request bodies are capped at ~4.5 MB

async function upload(req, res) {
  const userId = await requireUser(req);
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new HttpError(501, "File storage is not configured. Add a Vercel Blob store to the project.");
  }
  const params = new URL(req.url, "http://x").searchParams;
  const kind = oneOf(params.get("kind"), ["avatar", "evidence"], "kind");
  const rawName = (params.get("name") || "file").split(/[\\/]/).pop();
  const name = rawName.replace(/[^\w.\-]+/g, "_").slice(0, 100) || "file";
  const contentType = String(req.headers["content-type"] || "application/octet-stream").split(";")[0];
  if (kind === "avatar" && !/^image\/(png|jpe?g|webp|gif)$/i.test(contentType)) {
    throw new HttpError(400, "Profile picture must be a PNG, JPG, WEBP or GIF image.");
  }
  if (kind === "avatar" && Number(req.headers["content-length"]) > 3 * 1024 * 1024) {
    throw new HttpError(413, "Profile picture must be smaller than 3MB.");
  }
  const body = await readRaw(req, MAX_UPLOAD);
  if (!body.length) throw new HttpError(400, "Empty file.");
  const blob = await put(`veltask/${kind}/${userId}/${name}`, body, {
    access: "public",
    contentType,
    addRandomSuffix: true
  });
  send(res, 201, { url: blob.url, fileName: name });
}

// ===================================================================
// SAMPLE DATA
// ===================================================================
async function seed(req, res) {
  const userId = await requireUser(req);
  const sql = getSql();
  const me = await getUserRow(userId);
  const day = 24 * 3600 * 1000;
  const now = Date.now();
  const iso = (offsetDays) => new Date(now + offsetDays * day).toISOString();

  const mate = async (name) => {
    const pw = await hashPassword(randomBytes(16).toString("hex"));
    const r = await sql`
      INSERT INTO users (email, password_hash, display_name, university, email_verified, is_demo)
      VALUES (${`${name.split(" ")[0].toLowerCase()}-${randomBytes(4).toString("hex")}@demo.veltask.local`}, ${pw},
              ${name}, ${me.university}, true, true)
      RETURNING id`;
    return r[0].id;
  };
  const [tariq, chioma] = await Promise.all([mate("Tariq Yusuf"), mate("Chioma Okafor")]);

  await sql.transaction([
    sql`INSERT INTO assignments (user_id, course_code, course_name, title, description, deadline, priority, status) VALUES
      (${userId}, 'CSC 401', 'Software Engineering', 'Architecture Design Specification (ADS)', 'System sequence diagrams, API contracts, and deployment topology.', ${iso(3)}, 'High', 'In Progress'),
      (${userId}, 'MTH 305', 'Numerical Analysis', 'Runge-Kutta & Newton-Raphson Lab Report', 'Implement root-finding solvers and include error convergence plots.', ${iso(1)}, 'Urgent', 'Not Started'),
      (${userId}, 'SEN 302', 'Database Systems', 'Relational Normalization & SQL Indexing', 'Normalize raw university enrollment tables to 3NF/BCNF.', ${iso(-2)}, 'Medium', 'Done')`
  ]);

  const groupId = randomUUID();
  const gaId = randomUUID();
  const t1 = randomUUID(), t2 = randomUUID(), t3 = randomUUID();
  let code = generateInviteCode();
  await sql.transaction([
    sql`INSERT INTO groups (id, name, course, description, invite_code, created_by)
        VALUES (${groupId}, 'Capstone Team Nexus', 'SEN 499 — Final Year Project',
                'Collaborative smart campus task & attendance platform team.', ${code}, ${userId})`,
    sql`INSERT INTO group_members (group_id, user_id) VALUES (${groupId}, ${userId}), (${groupId}, ${tariq}), (${groupId}, ${chioma})`,
    sql`INSERT INTO group_assignments (id, group_id, title, description, deadline, created_by)
        VALUES (${gaId}, ${groupId}, 'Prototype Milestone 1 & Literature Review',
                'Deliver working MVP prototype, IEEE literature review, and test report.', ${iso(5)}, ${userId})`,
    sql`INSERT INTO group_tasks (id, group_id, group_assignment_id, title, assignee_id, deadline, status) VALUES
      (${t1}, ${groupId}, ${gaId}, 'Build Authentication & Dashboard UI', ${userId}, ${iso(1)}, 'Done'),
      (${t2}, ${groupId}, ${gaId}, 'Configure Database Schema & API', ${tariq}, ${iso(2)}, 'Done'),
      (${t3}, ${groupId}, ${gaId}, 'Draft IEEE Literature Review & Evaluation Metrics', ${chioma}, ${iso(3)}, 'In Progress')`,
    sql`INSERT INTO task_history (task_id, action, actor_name) VALUES
      (${t1}, 'Task assigned & completed', ${me.display_name}),
      (${t2}, 'Completed schema review', 'Tariq Yusuf'),
      (${t3}, 'Started literature review draft', 'Chioma Okafor')`
  ]);
  await logActivity({ userId, groupId, actorName: me.display_name, text: "Loaded sample university coursework & Capstone Team Nexus data", category: "group" });
  send(res, 201, { ok: true, groupId });
}

// ===================================================================
// ADMIN
// ===================================================================
async function adminStats(req, res) {
  const user = await getUserRow(await requireUser(req));
  if (!user || user.role !== "admin") throw new HttpError(403, "Admin access only.");
  const sql = getSql();
  const [users, assignments, groups, tasks] = await Promise.all([
    sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE is_demo)::int AS demo FROM users`,
    sql`SELECT count(*)::int AS n FROM assignments`,
    sql`SELECT count(*)::int AS n FROM groups`,
    sql`SELECT count(*)::int AS n FROM group_tasks`
  ]);
  send(res, 200, {
    users: users[0].n, demoUsers: users[0].demo,
    assignments: assignments[0].n, groups: groups[0].n, groupTasks: tasks[0].n
  });
}

// ===================================================================
// ROUTER
// ===================================================================
const routes = [
  ["GET", "health", async (req, res) => { await getSql()`SELECT 1`; send(res, 200, { ok: true }); }],
  ["POST", "auth/register", register],
  ["POST", "auth/login", login],
  ["POST", "auth/logout", logout],
  ["POST", "auth/demo", demo],
  ["POST", "auth/forgot", forgot],
  ["POST", "auth/reset", resetPassword],
  ["GET", "auth/verify", verifyEmail],
  ["POST", "auth/resend-verification", resendVerification],
  ["POST", "auth/change-password", changePassword],
  ["GET", "bootstrap", getBootstrap],
  ["PATCH", "profile", patchProfile],
  ["POST", "assignments", createAssignment],
  ["PATCH", "assignments/:id", updateAssignment],
  ["DELETE", "assignments/:id", deleteAssignment],
  ["POST", "groups", createGroup],
  ["POST", "groups/join", joinGroup],
  ["POST", "group-assignments", createGroupAssignment],
  ["POST", "group-tasks", createGroupTask],
  ["PATCH", "group-tasks/:id", updateGroupTask],
  ["POST", "evidence", createEvidence],
  ["POST", "notifications/read", markRead],
  ["POST", "reminders/scan", scanReminders],
  ["POST", "upload", upload],
  ["POST", "seed", seed],
  ["GET", "admin/stats", adminStats]
];

export async function handle(req, res) {
  try {
    const url = new URL(req.url, "http://x");
    // vercel.json rewrites /api/:path* to /api/index?__p=:path*, so prefer that value.
    const raw = url.searchParams.has("__p") ? url.searchParams.get("__p") : url.pathname.replace(/^\/api\/?/, "");
    const path = raw.replace(/^\/+/, "").replace(/\/+$/, "");
    const parts = path.split("/");
    for (const [method, pattern, fn] of routes) {
      if (method !== req.method) continue;
      const pp = pattern.split("/");
      if (pp.length !== parts.length) continue;
      const params = [];
      const match = pp.every((seg, i) => {
        if (seg.startsWith(":")) { params.push(decodeURIComponent(parts[i])); return true; }
        return seg === parts[i];
      });
      if (match) return await fn(req, res, ...params);
    }
    send(res, 404, { error: "Not found." });
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error("API error:", err);
    send(res, 500, { error: "Something went wrong on the server." });
  }
}
