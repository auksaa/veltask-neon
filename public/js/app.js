// Veltask client application (talks to the Vercel /api backed by Neon Postgres)
// Chart.js is loaded globally from index.html.

// =========================================================================
// APPLICATION STATE & API CLIENT
// =========================================================================
const POLL_MS = 20000;

const state = {
  user: null, // { uid, email } once signed in
  profile: {
    displayName: "Student",
    email: "",
    university: "University",
    department: "",
    matricId: "",
    photoURL: "",
    theme: "light",
    emailVerified: true,
    reminders: { threeDays: true, oneDay: true, deadlineDay: true }
  },
  assignments: [],
  groups: [],
  groupAssignments: [],
  groupTasks: [],
  evidenceList: [],
  activities: [],
  notifications: [],
  activeView: "dashboard",
  selectedGroupId: null,
  notifCategory: "ALL",
  lastSnapshot: "",
  pollTimer: null
};

const charts = {
  statusDoughnut: null,
  courseBar: null,
  contributionBar: null
};

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`/api/${path}`, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function uploadFile(file, kind) {
  const maxMb = kind === "avatar" ? 3 : 4;
  if (file.size > maxMb * 1024 * 1024) {
    throw new Error(`File must be smaller than ${maxMb}MB.`);
  }
  const res = await fetch(`/api/upload?kind=${kind}&name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data?.error || "Upload failed.");
  return data; // { url, fileName }
}

// =========================================================================
// UI UTILITIES (TOASTS, LOADER, MODALS, FORMATTING)
// =========================================================================
function showToast(message, type = "info") {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const palette = {
    success: "bg-emerald-600 text-white",
    error: "bg-rose-600 text-white",
    warning: "bg-amber-500 text-slate-950",
    info: "bg-[#14213D] text-white"
  };
  const toast = document.createElement("div");
  toast.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-xs font-semibold flex items-center justify-between gap-3 transition-all ${palette[type] || palette.info}`;
  toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(8px)";
    setTimeout(() => toast.remove(), 220);
  }, 3400);
}

function setLoading(show, text = "Syncing with Veltask...") {
  const loader = document.getElementById("globalLoader");
  const label = document.getElementById("globalLoaderText");
  if (!loader) return;
  if (label) label.textContent = text;
  loader.classList.toggle("hidden", !show);
  loader.classList.toggle("flex", show);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove("hidden");
  el.classList.add("flex");
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add("hidden");
  el.classList.remove("flex");
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDateTime(isoOrDate) {
  if (!isoOrDate) return "No deadline";
  const d = isoOrDate?.toDate ? isoOrDate.toDate() : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "Invalid date";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function isOverdue(deadline, status) {
  if (!deadline || status === "Done") return false;
  const d = deadline?.toDate ? deadline.toDate() : new Date(deadline);
  return !Number.isNaN(d.getTime()) && d.getTime() < Date.now();
}

function getAvatarUrl(profile) {
  if (profile?.photoURL) return profile.photoURL;
  const name = encodeURIComponent(profile?.displayName || "Student");
  return `https://ui-avatars.com/api/?name=${name}&background=2563EB&color=fff`;
}


// =========================================================================
// DATA SYNC (replaces the old Firestore listeners: fetch + 20s polling)
// =========================================================================
function applyBootstrap(data) {
  const previousIds = new Set(state.notifications.map((n) => n.id));
  const firstLoad = !state.user;

  state.user = { uid: data.profile.id, email: data.profile.email };
  state.profile = { ...state.profile, ...data.profile };
  state.assignments = data.assignments;
  state.groups = data.groups;
  state.groupAssignments = data.groupAssignments;
  state.groupTasks = data.groupTasks;
  state.evidenceList = data.evidenceList;
  state.activities = data.activities;
  state.notifications = data.notifications;

  if (!state.selectedGroupId || !state.groups.some((g) => g.id === state.selectedGroupId)) {
    state.selectedGroupId = state.groups[0]?.id || null;
  }

  applyTheme(state.profile.theme || "light");
  document.getElementById("verifyEmailBanner")?.classList.toggle("hidden", Boolean(state.profile.emailVerified));
  renderAll();

  // Browser alerts for notifications that appeared since the last sync
  if (!firstLoad && "Notification" in window && Notification.permission === "granted") {
    data.notifications
      .filter((n) => !n.read && !previousIds.has(n.id))
      .slice(0, 3)
      .forEach((n) => { try { new Notification(n.title, { body: n.message }); } catch {} });
  }
}

/**
 * Pulls the latest data. `silent` refreshes (polling) skip the re-render when nothing changed
 * or when the user is in the middle of editing something.
 */
async function refresh({ silent = false } = {}) {
  if (silent) {
    const modalOpen = document.querySelector(".fixed.flex[id$='Modal']");
    const el = document.activeElement;
    const editing = el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    if (modalOpen || editing || document.hidden) return;
  }
  try {
    const data = await api("bootstrap");
    const snapshot = JSON.stringify(data);
    if (silent && snapshot === state.lastSnapshot) return;
    state.lastSnapshot = snapshot;
    applyBootstrap(data);
  } catch (err) {
    if (err.status === 401) {
      stopPolling();
      state.user = null;
      showAuthView();
      if (!silent) showToast(err.message, "warning");
    } else if (!silent) {
      showToast(err.message || "Could not sync with the server.", "error");
    }
  }
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(() => refresh({ silent: true }), POLL_MS);
}

function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
}

/** Runs a mutation with a loader, shows errors as toasts, then re-syncs. Returns true on success. */
async function run(label, fn, { sync = true } = {}) {
  setLoading(true, label);
  try {
    await fn();
    if (sync) await refresh();
    return true;
  } catch (err) {
    if (err.status === 401) {
      stopPolling();
      state.user = null;
      showAuthView();
    }
    showToast(err.message || "Something went wrong.", "error");
    return false;
  } finally {
    setLoading(false);
  }
}

async function enterApp() {
  const data = await api("bootstrap");
  state.lastSnapshot = JSON.stringify(data);
  state.user = null; // so applyBootstrap treats this as the first load
  state.notifications = [];
  applyBootstrap(data);
  showAppShell();
  startPolling();
}

// =========================================================================
// AUTHENTICATION & SESSION MANAGEMENT
// =========================================================================
function setAuthAlert(message, isError = true) {
  const el = document.getElementById("authAlert");
  if (!el) return;
  el.textContent = message;
  el.className = `mb-4 p-3.5 rounded-xl text-xs font-medium border ${
    isError
      ? "bg-rose-50 border-rose-200 text-rose-700"
      : "bg-emerald-50 border-emerald-200 text-emerald-700"
  }`;
  el.classList.remove("hidden");
}

function clearAuthAlert() {
  const el = document.getElementById("authAlert");
  if (el) el.classList.add("hidden");
}

function initAuthEvents() {
  const tabLogin = document.getElementById("tabLogin");
  const tabSignup = document.getElementById("tabSignup");
  const loginForm = document.getElementById("loginForm");
  const signupForm = document.getElementById("signupForm");

  tabLogin?.addEventListener("click", () => {
    clearAuthAlert();
    tabLogin.className = "auth-tab py-2.5 text-sm font-semibold rounded-lg bg-white text-[#14213D] shadow-sm transition";
    tabSignup.className = "auth-tab py-2.5 text-sm font-semibold rounded-lg text-slate-600 hover:text-[#14213D] transition";
    loginForm.classList.remove("hidden");
    signupForm.classList.add("hidden");
  });

  tabSignup?.addEventListener("click", () => {
    clearAuthAlert();
    tabSignup.className = "auth-tab py-2.5 text-sm font-semibold rounded-lg bg-white text-[#14213D] shadow-sm transition";
    tabLogin.className = "auth-tab py-2.5 text-sm font-semibold rounded-lg text-slate-600 hover:text-[#14213D] transition";
    signupForm.classList.remove("hidden");
    loginForm.classList.add("hidden");
  });

  loginForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthAlert();
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    if (!email || !password) return setAuthAlert("Please enter both your email and password.");
    setLoading(true, "Signing in to Veltask...");
    try {
      await api("auth/login", { method: "POST", body: { email, password } });
      await enterApp();
      loginForm.reset();
      showToast("Welcome back to Veltask!", "success");
    } catch (err) {
      setAuthAlert(err.message || "Unable to sign in. Check your credentials.");
    } finally {
      setLoading(false);
    }
  });

  signupForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthAlert();
    const name = document.getElementById("signupName").value.trim();
    const matricId = document.getElementById("signupMatric").value.trim();
    const email = document.getElementById("signupEmail").value.trim();
    const university = document.getElementById("signupUniversity").value.trim();
    const department = document.getElementById("signupDepartment").value.trim();
    const password = document.getElementById("signupPassword").value;
    const confirmPassword = document.getElementById("signupConfirmPassword").value;
    const avatarFile = document.getElementById("signupAvatar").files[0];

    if (!name || !email || !university || !password) {
      return setAuthAlert("Please complete all required fields (*).");
    }
    if (password.length < 8) return setAuthAlert("Password must be at least 8 characters.");
    if (password !== confirmPassword) return setAuthAlert("Passwords do not match.");

    setLoading(true, "Creating your academic account...");
    try {
      await api("auth/register", {
        method: "POST",
        body: { name, email, password, university, department, matricId }
      });
      if (avatarFile) {
        try {
          const up = await uploadFile(avatarFile, "avatar");
          await api("profile", { method: "PATCH", body: { photoURL: up.url } });
        } catch (err) {
          showToast(`Account created, but the profile picture failed: ${err.message}`, "warning");
        }
      }
      await enterApp();
      signupForm.reset();
      showToast("Account created! Check your email to verify it.", "success");
    } catch (err) {
      setAuthAlert(err.message || "Sign up failed.");
    } finally {
      setLoading(false);
    }
  });

  // Forgot password
  document.getElementById("openForgotModalBtn")?.addEventListener("click", () => {
    const existingEmail = document.getElementById("loginEmail")?.value.trim();
    if (existingEmail) document.getElementById("resetEmailInput").value = existingEmail;
    openModal("forgotPasswordModal");
  });

  document.getElementById("forgotPasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("resetEmailInput").value.trim();
    if (!email) return;
    setLoading(true, "Sending password reset email...");
    try {
      await api("auth/forgot", { method: "POST", body: { email } });
      closeModal("forgotPasswordModal");
      showToast(`If an account exists for ${email}, a reset link is on its way.`, "success");
    } catch (err) {
      showToast(err.message || "Failed to send reset link.", "error");
    } finally {
      setLoading(false);
    }
  });

  // Set new password (arrives from the emailed ?reset=TOKEN link)
  document.getElementById("resetPasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = new URLSearchParams(location.search).get("reset");
    const password = document.getElementById("resetNewPasswordInput").value;
    const confirm = document.getElementById("resetConfirmPasswordInput").value;
    if (password.length < 8) return showToast("Password must be at least 8 characters.", "error");
    if (password !== confirm) return showToast("Passwords do not match.", "error");
    setLoading(true, "Updating password...");
    try {
      await api("auth/reset", { method: "POST", body: { token, password } });
      history.replaceState({}, "", location.pathname);
      closeModal("resetPasswordModal");
      e.target.reset();
      showToast("Password updated. You can sign in now.", "success");
    } catch (err) {
      showToast(err.message || "Could not reset password.", "error");
    } finally {
      setLoading(false);
    }
  });

  // Instant Evaluator / Guest Session (a real, temporary server-side demo account)
  document.getElementById("demoAccessBtn")?.addEventListener("click", async () => {
    setLoading(true, "Preparing evaluator workspace...");
    try {
      await api("auth/demo", { method: "POST", body: {} });
      await enterApp();
      showToast("Signed in to Veltask Evaluator Workspace", "success");
    } catch (err) {
      setAuthAlert(err.message || "Could not start the evaluator session.");
    } finally {
      setLoading(false);
    }
  });

  // Email verification banner
  document.getElementById("resendVerificationBtn")?.addEventListener("click", async () => {
    try {
      await api("auth/resend-verification", { method: "POST", body: {} });
      showToast("Verification email sent. Check your inbox.", "success");
    } catch (err) {
      showToast(err.message || "Could not send verification email.", "error");
    }
  });

  document.getElementById("refreshVerificationBtn")?.addEventListener("click", async () => {
    await refresh();
    showToast(state.profile.emailVerified ? "Email verified!" : "Not yet verified.", "info");
  });

  // Logout
  const handleLogout = async () => {
    stopPolling();
    try { await api("auth/logout", { method: "POST", body: {} }); } catch {}
    state.user = null;
    state.lastSnapshot = "";
    state.assignments = [];
    state.groups = [];
    state.groupAssignments = [];
    state.groupTasks = [];
    state.evidenceList = [];
    state.activities = [];
    state.notifications = [];
    state.selectedGroupId = null;
    document.body.classList.remove("dark-mode");
    showAuthView();
    showToast("Signed out successfully.", "info");
  };
  document.getElementById("sidebarLogoutBtn")?.addEventListener("click", handleLogout);
  document.getElementById("settingsLogoutBtn")?.addEventListener("click", handleLogout);
}

function showAuthView() {
  document.getElementById("appShell")?.classList.add("hidden");
  document.getElementById("authView")?.classList.remove("hidden");
}

function showAppShell() {
  document.getElementById("authView")?.classList.add("hidden");
  document.getElementById("appShell")?.classList.remove("hidden");
  document.getElementById("verifyEmailBanner")?.classList.toggle("hidden", Boolean(state.profile.emailVerified));
  switchView(state.activeView || "dashboard");
}

// =========================================================================
// NAVIGATION & THEME
// =========================================================================
function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".page-view").forEach((sec) => {
    sec.classList.toggle("hidden", sec.id !== `view-${viewName}`);
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === viewName);
  });
  document.querySelectorAll(".mobile-nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === viewName);
  });
  if (viewName === "dashboard" || viewName === "contribution") {
    renderCharts();
  }
}

function applyTheme(theme) {
  document.body.classList.toggle("dark-mode", theme === "dark");
  const sel = document.getElementById("themeSelect");
  if (sel) sel.value = theme;
}

function initNavigationEvents() {
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.addEventListener("click", () => switchView(el.dataset.nav));
  });
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
}

// =========================================================================
// ASSIGNMENTS: MODAL & LIST RENDERING
// =========================================================================
function openAssignmentModal(assignment = null) {
  document.getElementById("assignmentEditId").value = assignment ? assignment.id : "";
  document.getElementById("assignmentModalTitle").textContent = assignment ? "Edit Assignment" : "Create Assignment";
  document.getElementById("assignCourseCode").value = assignment?.courseCode || "";
  document.getElementById("assignCourseName").value = assignment?.courseName || "";
  document.getElementById("assignTitle").value = assignment?.title || "";
  document.getElementById("assignDescription").value = assignment?.description || "";
  document.getElementById("assignPriority").value = assignment?.priority || "Medium";
  document.getElementById("assignStatus").value = assignment?.status || "Not Started";

  if (assignment?.deadline) {
    const d = new Date(assignment.deadline);
    const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    document.getElementById("assignDeadline").value = localIso;
  } else {
    const tomorrow = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    const localIso = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    document.getElementById("assignDeadline").value = localIso;
  }
  openModal("assignmentModal");
}

function renderAssignments() {
  const container = document.getElementById("assignmentsListContainer");
  if (!container) return;

  const q = (document.getElementById("assignmentSearchInput")?.value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("assignmentStatusFilter")?.value || "ALL";
  const priorityFilter = document.getElementById("assignmentPriorityFilter")?.value || "ALL";

  const filtered = state.assignments.filter((a) => {
    const matchesQuery =
      !q ||
      [a.title, a.courseCode, a.courseName, a.description]
        .filter(Boolean)
        .some((field) => field.toLowerCase().includes(q));
    const matchesStatus = statusFilter === "ALL" || a.status === statusFilter;
    const matchesPriority = priorityFilter === "ALL" || a.priority === priorityFilter;
    return matchesQuery && matchesStatus && matchesPriority;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-10 border border-slate-200/80 text-center space-y-2">
        <div class="text-base font-bold text-[#14213D]">No assignments match your filters</div>
        <p class="text-xs text-slate-500">Create a new course assignment or clear your search filters.</p>
      </div>
    `;
    return;
  }

  const priorityColors = {
    Urgent: "bg-rose-100 text-rose-700",
    High: "bg-amber-100 text-amber-800",
    Medium: "bg-blue-100 text-[#2563EB]",
    Low: "bg-slate-100 text-slate-600"
  };

  container.innerHTML = filtered
    .map((a) => {
      const overdue = isOverdue(a.deadline, a.status);
      return `
      <div class="bg-white rounded-2xl p-5 border ${overdue ? "border-rose-300" : "border-slate-200/80"} shadow-sm flex flex-col justify-between gap-4">
        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-lg bg-[#14213D] text-white">${escapeHtml(a.courseCode)}</span>
            <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${priorityColors[a.priority] || priorityColors.Medium}">${escapeHtml(a.priority)}</span>
          </div>
          <div class="text-xs font-medium text-slate-500">${escapeHtml(a.courseName)}</div>
          <h3 class="text-base font-bold text-[#14213D] leading-snug">${escapeHtml(a.title)}</h3>
          ${a.description ? `<p class="text-xs text-slate-600 line-clamp-2">${escapeHtml(a.description)}</p>` : ""}
        </div>

        <div class="space-y-3 pt-3 border-t border-slate-100">
          <div class="flex items-center justify-between text-xs">
            <span class="${overdue ? "text-rose-600 font-bold" : "text-slate-500"}">
              ${overdue ? "Overdue: " : "Due: "}${formatDateTime(a.deadline)}
            </span>
            <select data-asg-status="${a.id}" class="text-xs font-semibold px-2.5 py-1 rounded-lg border border-slate-200 bg-white cursor-pointer">
              <option value="Not Started" ${a.status === "Not Started" ? "selected" : ""}>Not Started</option>
              <option value="In Progress" ${a.status === "In Progress" ? "selected" : ""}>In Progress</option>
              <option value="Done" ${a.status === "Done" ? "selected" : ""}>Done</option>
            </select>
          </div>
          <div class="flex items-center justify-end gap-2">
            <button type="button" data-edit-asg="${a.id}" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-[#14213D] cursor-pointer">Edit</button>
            <button type="button" data-del-asg="${a.id}" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer">Delete</button>
          </div>
        </div>
      </div>`;
    })
    .join("");

  container.querySelectorAll("[data-edit-asg]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = state.assignments.find((x) => x.id === btn.dataset.editAsg);
      if (found) openAssignmentModal(found);
    });
  });

  container.querySelectorAll("[data-del-asg]").forEach((btn) => {
    btn.addEventListener("click", () => deleteAssignment(btn.dataset.delAsg));
  });

  container.querySelectorAll("[data-asg-status]").forEach((sel) => {
    sel.addEventListener("change", () => quickCycleStatus(sel.dataset.asgStatus, sel.value));
  });
}

// =========================================================================
// ASSIGNMENT ACTIONS
// =========================================================================
async function saveAssignment(e) {
  e.preventDefault();
  const editId = document.getElementById("assignmentEditId").value;
  const courseCode = document.getElementById("assignCourseCode").value.trim().toUpperCase();
  const courseName = document.getElementById("assignCourseName").value.trim();
  const title = document.getElementById("assignTitle").value.trim();
  const description = document.getElementById("assignDescription").value.trim();
  const deadlineRaw = document.getElementById("assignDeadline").value;
  const priority = document.getElementById("assignPriority").value;
  const status = document.getElementById("assignStatus").value;

  if (!courseCode || !courseName || !title || !deadlineRaw) {
    return showToast("Please fill in course code, course name, title, and deadline.", "error");
  }

  const body = {
    courseCode, courseName, title, description,
    deadline: new Date(deadlineRaw).toISOString(),
    priority, status
  };

  const ok = await run("Saving assignment...", () =>
    api(editId ? `assignments/${editId}` : "assignments", { method: editId ? "PATCH" : "POST", body })
  );
  if (ok) {
    closeModal("assignmentModal");
    showToast(editId ? "Assignment updated!" : "Assignment created!", "success");
  }
}

async function deleteAssignment(id) {
  const target = state.assignments.find((a) => a.id === id);
  if (!confirm(`Delete "${target?.title || "this assignment"}"? This cannot be undone.`)) return;
  const ok = await run("Deleting...", () => api(`assignments/${id}`, { method: "DELETE" }));
  if (ok) showToast("Assignment deleted.", "info");
}

async function quickCycleStatus(id, nextStatus) {
  state.assignments = state.assignments.map((a) => (a.id === id ? { ...a, status: nextStatus } : a));
  renderAll();
  await run("Updating...", () => api(`assignments/${id}`, { method: "PATCH", body: { status: nextStatus } }));
}

// =========================================================================
// GROUP ACTIONS
// =========================================================================
async function createGroup(e) {
  e.preventDefault();
  const name = document.getElementById("groupNameInput").value.trim();
  const course = document.getElementById("groupCourseInput").value.trim();
  const description = document.getElementById("groupDescInput").value.trim();
  if (!name || !description) return showToast("Group name and description are required.", "error");

  let created = null;
  const ok = await run("Creating group...", async () => {
    created = await api("groups", { method: "POST", body: { name, course, description } });
  }, { sync: false });
  if (!ok) return;
  state.selectedGroupId = created.id;
  closeModal("createGroupModal");
  document.getElementById("createGroupForm").reset();
  await refresh();
  showToast(`Group created! Invite code: ${created.inviteCode}`, "success");
}

async function joinGroupByCode(e) {
  e.preventDefault();
  const code = document.getElementById("joinInviteCodeInput").value.trim().toUpperCase();
  if (!code) return;
  let joined = null;
  const ok = await run("Joining group...", async () => {
    joined = await api("groups/join", { method: "POST", body: { code } });
  }, { sync: false });
  if (!ok) return;
  state.selectedGroupId = joined.id;
  closeModal("joinGroupModal");
  document.getElementById("joinGroupForm").reset();
  await refresh();
  showToast(joined.alreadyMember ? `You're already in "${joined.name}".` : `Joined "${joined.name}"!`, "success");
}

async function createGroupAssignment(e) {
  e.preventDefault();
  if (!state.selectedGroupId) return showToast("Select a group first.", "error");
  const title = document.getElementById("groupAssignTitle").value.trim();
  const description = document.getElementById("groupAssignDesc").value.trim();
  const deadlineRaw = document.getElementById("groupAssignDeadline").value;
  if (!title || !deadlineRaw) return showToast("Title and deadline are required.", "error");

  const ok = await run("Creating group assignment...", () =>
    api("group-assignments", {
      method: "POST",
      body: { groupId: state.selectedGroupId, title, description, deadline: new Date(deadlineRaw).toISOString() }
    })
  );
  if (ok) {
    closeModal("createGroupAssignmentModal");
    document.getElementById("createGroupAssignmentForm").reset();
    showToast("Group assignment created!", "success");
  }
}

async function createSubTask(e) {
  e.preventDefault();
  const groupAssignmentId = document.getElementById("subTaskGroupAssignmentSelect").value;
  const title = document.getElementById("subTaskTitleInput").value.trim();
  const assigneeSelect = document.getElementById("subTaskAssigneeSelect");
  const assigneeId = assigneeSelect.value;
  const assigneeName = assigneeSelect.selectedOptions[0]?.dataset.name || "Member";
  const deadlineRaw = document.getElementById("subTaskDeadlineInput").value;
  if (!title || !deadlineRaw) return showToast("Task title and deadline are required.", "error");

  const ok = await run("Assigning task...", () =>
    api("group-tasks", {
      method: "POST",
      body: { groupAssignmentId, title, assigneeId, deadline: new Date(deadlineRaw).toISOString() }
    })
  );
  if (ok) {
    closeModal("createSubTaskModal");
    document.getElementById("createSubTaskForm").reset();
    showToast(`Sub-task assigned to ${assigneeName}`, "success");
  }
}

async function updateGroupTaskStatus(taskId, nextStatus) {
  state.groupTasks = state.groupTasks.map((t) => (t.id === taskId ? { ...t, status: nextStatus } : t));
  renderAll();
  await run("Updating task...", () => api(`group-tasks/${taskId}`, { method: "PATCH", body: { status: nextStatus } }));
}

async function handleEvidenceSubmit(e) {
  e.preventDefault();
  const taskId = document.getElementById("evidenceTaskId").value;
  const file = document.getElementById("evidenceFileInput").files[0];
  const linkUrl = document.getElementById("evidenceLinkInput").value.trim();
  const note = document.getElementById("evidenceNoteInput").value.trim();
  if (!note) return showToast("Please provide a completion note.", "error");

  const ok = await run("Uploading evidence...", async () => {
    let url = linkUrl;
    let fileName = "";
    if (file) {
      const up = await uploadFile(file, "evidence");
      url = up.url;
      fileName = up.fileName;
    }
    await api("evidence", { method: "POST", body: { taskId, note, url, fileName } });
  });
  if (ok) {
    document.getElementById("evidenceUploadForm").reset();
    closeModal("evidenceModal");
    showToast("Evidence uploaded!", "success");
  }
}

// =========================================================================
// NOTIFICATION & SAMPLE-DATA ACTIONS
// =========================================================================
async function markNotificationRead(id) {
  state.notifications = state.notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
  renderNotifications();
  updateBadges();
  try { await api("notifications/read", { method: "POST", body: { ids: [id] } }); } catch {}
}

async function markAllNotificationsRead() {
  state.notifications = state.notifications.map((n) => ({ ...n, read: true }));
  renderNotifications();
  updateBadges();
  try { await api("notifications/read", { method: "POST", body: {} }); } catch {}
}

async function scanDeadlineReminders(showFeedback = false) {
  try {
    const r = await api("reminders/scan", { method: "POST", body: {} });
    await refresh();
    if (showFeedback) {
      showToast(
        r.created > 0
          ? `Deadline scan complete: ${r.created} new reminder(s) created.`
          : "Deadline scan complete: no new 3d/1d/0d alerts triggered.",
        "info"
      );
    }
  } catch (err) {
    if (showFeedback) showToast(err.message || "Deadline scan failed.", "error");
  }
}

async function loadSampleAcademicData() {
  let result = null;
  const ok = await run("Seeding sample academic data...", async () => {
    result = await api("seed", { method: "POST", body: {} });
  }, { sync: false });
  if (!ok) return;
  state.selectedGroupId = result.groupId;
  await refresh();
  showToast("Sample academic data loaded!", "success");
}

// =========================================================================
// GROUPS, TASKS & EVIDENCE RENDERING
// =========================================================================
function openSubTaskModal() {
  const group = state.groups.find((g) => g.id === state.selectedGroupId);
  if (!group) return showToast("Select a group first.", "error");
  const groupAsgs = state.groupAssignments.filter((ga) => ga.groupId === group.id);
  if (groupAsgs.length === 0) {
    return showToast("Create a group assignment first before dividing sub-tasks.", "warning");
  }

  const asgSelect = document.getElementById("subTaskGroupAssignmentSelect");
  asgSelect.innerHTML = groupAsgs
    .map((ga) => `<option value="${ga.id}">${escapeHtml(ga.title)}</option>`)
    .join("");

  const memberSelect = document.getElementById("subTaskAssigneeSelect");
  const members = group.members || [{ uid: state.user?.uid || "guest", name: state.profile.displayName || "Student" }];
  memberSelect.innerHTML = members
    .map((m) => `<option value="${m.uid}" data-name="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`)
    .join("");

  const defaultDue = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  document.getElementById("subTaskDeadlineInput").value = new Date(defaultDue.getTime() - defaultDue.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);

  openModal("createSubTaskModal");
}

function openEvidenceModal(taskId) {
  const task = state.groupTasks.find((t) => t.id === taskId);
  if (!task) return;
  document.getElementById("evidenceTaskId").value = task.id;
  document.getElementById("evidenceModalTitle").textContent = task.title;
  document.getElementById("evidenceModalSubtitle").textContent = `Assigned to ${task.assigneeName} • Due ${formatDateTime(task.deadline)}`;

  const items = state.evidenceList.filter((ev) => ev.taskId === taskId);
  document.getElementById("evidenceItemsList").innerHTML =
    items.length === 0
      ? `<p class="text-xs text-slate-400">No evidence uploaded yet.</p>`
      : items
          .map(
            (ev) => `
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2 text-xs">
            <div>
              <div class="font-semibold text-[#14213D]">${escapeHtml(ev.note || "Evidence submission")}</div>
              <div class="text-[11px] text-slate-500">By ${escapeHtml(ev.uploadedByName)} • ${formatDateTime(ev.createdAt)}</div>
            </div>
            ${
              ev.url
                ? `<a href="${escapeHtml(ev.url)}" target="_blank" rel="noopener noreferrer" class="text-[#2563EB] font-semibold hover:underline shrink-0">View</a>`
                : `<span class="text-[11px] text-slate-400">${escapeHtml(ev.fileName || "Note")}</span>`
            }
          </div>`
          )
          .join("");

  const hist = task.history || [];
  document.getElementById("taskHistoryList").innerHTML =
    hist.length === 0
      ? `<p class="text-xs text-slate-400">No history entries.</p>`
      : hist
          .slice()
          .reverse()
          .map(
            (h) => `
          <div class="p-2 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
            <span class="font-medium text-slate-700">${escapeHtml(h.action)}</span>
            <span class="text-[10px] text-slate-400">${formatDateTime(h.timestamp)}</span>
          </div>`
          )
          .join("");

  openModal("evidenceModal");
}

function renderGroups() {
  const listEl = document.getElementById("groupsListContainer");
  const wsEl = document.getElementById("activeGroupWorkspace");
  if (!listEl || !wsEl) return;

  if (state.groups.length === 0) {
    listEl.innerHTML = `
      <div class="bg-white rounded-2xl p-6 border border-slate-200/80 text-center space-y-2">
        <div class="text-sm font-bold text-[#14213D]">No groups yet</div>
        <p class="text-xs text-slate-500">Create a project group or join one using an invite code.</p>
      </div>`;
    wsEl.innerHTML = `
      <div class="bg-white rounded-2xl p-10 border border-slate-200/80 text-center">
        <p class="text-sm font-semibold text-[#14213D]">Your group workspace will appear here</p>
      </div>`;
    return;
  }

  if (!state.selectedGroupId || !state.groups.some((g) => g.id === state.selectedGroupId)) {
    state.selectedGroupId = state.groups[0].id;
  }

  listEl.innerHTML = state.groups
    .map((g) => {
      const active = g.id === state.selectedGroupId;
      return `
      <button type="button" data-select-group="${g.id}" class="w-full text-left p-4 rounded-2xl border transition cursor-pointer ${
        active
          ? "bg-[#14213D] text-white border-[#14213D] shadow-md"
          : "bg-white text-[#14213D] border-slate-200/80 hover:border-[#2563EB]"
      }">
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-sm truncate">${escapeHtml(g.name)}</span>
          <span class="text-[10px] font-mono px-2 py-0.5 rounded ${active ? "bg-white/15 text-sky-300" : "bg-blue-50 text-[#2563EB]"}">${escapeHtml(g.inviteCode)}</span>
        </div>
        <div class="text-xs mt-1 truncate ${active ? "text-slate-300" : "text-slate-500"}">${escapeHtml(g.course || "Academic Group")}</div>
        <div class="text-[11px] mt-2 ${active ? "text-slate-400" : "text-slate-400"}">${(g.members || []).length} member(s)</div>
      </button>`;
    })
    .join("");

  listEl.querySelectorAll("[data-select-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedGroupId = btn.dataset.selectGroup;
      renderGroups();
    });
  });

  const group = state.groups.find((g) => g.id === state.selectedGroupId);
  const gAssignments = state.groupAssignments.filter((ga) => ga.groupId === group.id);
  const gTasks = state.groupTasks.filter((gt) => gt.groupId === group.id);

  wsEl.innerHTML = `
    <div class="bg-white rounded-2xl p-6 border border-slate-200/80 shadow-sm space-y-6">
      <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 border-b border-slate-100 pb-5">
        <div>
          <div class="flex items-center gap-2.5 flex-wrap">
            <h2 class="text-xl font-extrabold text-[#14213D]">${escapeHtml(group.name)}</h2>
            <span class="px-2.5 py-1 rounded-lg bg-blue-50 text-[#2563EB] text-xs font-mono font-bold">Invite Code: ${escapeHtml(group.inviteCode)}</span>
            <button type="button" id="copyInviteCodeBtn" class="text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer">Copy</button>
          </div>
          <p class="text-sm text-slate-600 mt-1.5">${escapeHtml(group.description)}</p>
        </div>
        <div class="flex flex-wrap gap-2 shrink-0">
          <button type="button" id="openNewGroupAssignBtn" class="px-3.5 py-2 rounded-xl bg-[#14213D] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer">+ Group Assignment</button>
          <button type="button" id="openNewSubTaskBtn" class="px-3.5 py-2 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">+ Assign Sub-Task</button>
        </div>
      </div>

      <!-- Group Members -->
      <div>
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">Group Members (${(group.members || []).length})</h3>
        <div class="flex flex-wrap gap-2">
          ${(group.members || [])
            .map(
              (m) => `
            <span class="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs font-semibold text-[#14213D]">
              ${escapeHtml(m.name)} ${m.university ? `<span class="text-slate-400 font-normal">• ${escapeHtml(m.university)}</span>` : ""}
            </span>`
            )
            .join("")}
        </div>
      </div>

      <!-- Group Assignments & Divided Sub-Tasks -->
      <div class="space-y-4">
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500">Group Assignments &amp; Sub-Tasks</h3>
        ${
          gAssignments.length === 0
            ? `<p class="text-xs text-slate-400 py-4">No group assignments created yet. Click "+ Group Assignment" to start.</p>`
            : gAssignments
                .map((ga) => {
                  const subTasks = gTasks.filter((t) => t.groupAssignmentId === ga.id);
                  return `
                  <div class="rounded-2xl border border-slate-200/90 p-4 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div class="font-bold text-sm text-[#14213D]">${escapeHtml(ga.title)}</div>
                        ${ga.description ? `<div class="text-xs text-slate-500">${escapeHtml(ga.description)}</div>` : ""}
                      </div>
                      <span class="text-xs font-semibold text-slate-500">Due: ${formatDateTime(ga.deadline)}</span>
                    </div>

                    <div class="space-y-2 pl-2 border-l-2 border-[#2563EB]/30">
                      ${
                        subTasks.length === 0
                          ? `<p class="text-xs text-slate-400">No sub-tasks divided yet.</p>`
                          : subTasks
                              .map((st) => {
                                const evCount = state.evidenceList.filter((e) => e.taskId === st.id).length;
                                return `
                                <div class="p-3 rounded-xl bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                  <div>
                                    <div class="text-xs font-bold text-[#14213D]">${escapeHtml(st.title)}</div>
                                    <div class="text-[11px] text-slate-500">Assignee: <strong>${escapeHtml(st.assigneeName)}</strong> • Due ${formatDateTime(st.deadline)}</div>
                                  </div>
                                  <div class="flex items-center gap-2 flex-wrap">
                                    <select data-gtask-status="${st.id}" class="text-xs font-semibold px-2 py-1 rounded-lg border border-slate-200 bg-white cursor-pointer">
                                      <option value="Not Started" ${st.status === "Not Started" ? "selected" : ""}>Not Started</option>
                                      <option value="In Progress" ${st.status === "In Progress" ? "selected" : ""}>In Progress</option>
                                      <option value="Done" ${st.status === "Done" ? "selected" : ""}>Done</option>
                                    </select>
                                    <button type="button" data-open-evidence="${st.id}" class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#2563EB] text-xs font-semibold cursor-pointer">
                                      Evidence &amp; History (${evCount})
                                    </button>
                                  </div>
                                </div>`;
                              })
                              .join("")
                      }
                    </div>
                  </div>`;
                })
                .join("")
        }
      </div>
    </div>`;

  document.getElementById("copyInviteCodeBtn")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(group.inviteCode);
    showToast(`Copied invite code ${group.inviteCode}`, "info");
  });
  document.getElementById("openNewGroupAssignBtn")?.addEventListener("click", () => openModal("createGroupAssignmentModal"));
  document.getElementById("openNewSubTaskBtn")?.addEventListener("click", openSubTaskModal);

  wsEl.querySelectorAll("[data-gtask-status]").forEach((sel) => {
    sel.addEventListener("change", () => updateGroupTaskStatus(sel.dataset.gtaskStatus, sel.value));
  });
  wsEl.querySelectorAll("[data-open-evidence]").forEach((btn) => {
    btn.addEventListener("click", () => openEvidenceModal(btn.dataset.openEvidence));
  });
}

function renderMyTasks() {
  const container = document.getElementById("myAssignedTasksContainer");
  if (!container) return;
  const uid = state.user?.uid || "guest";
  const filter = document.getElementById("myTasksStatusFilter")?.value || "ALL";

  const mine = state.groupTasks.filter((t) => {
    const isMine = t.assigneeId === uid || t.assigneeName === state.profile.displayName;
    const matchesStatus = filter === "ALL" || t.status === filter;
    return isMine && matchesStatus;
  });

  if (mine.length === 0) {
    container.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-10 border border-slate-200/80 text-center">
        <p class="text-sm font-bold text-[#14213D]">No assigned group tasks in this filter</p>
        <p class="text-xs text-slate-500 mt-1">Group sub-tasks assigned to you will appear here.</p>
      </div>`;
    return;
  }

  container.innerHTML = mine
    .map((t) => {
      const grp = state.groups.find((g) => g.id === t.groupId);
      const evCount = state.evidenceList.filter((e) => e.taskId === t.id).length;
      return `
      <div class="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-50 text-[#2563EB]">${escapeHtml(grp?.name || "Group")}</span>
          <span class="text-xs text-slate-500">Due: ${formatDateTime(t.deadline)}</span>
        </div>
        <h3 class="text-base font-bold text-[#14213D]">${escapeHtml(t.title)}</h3>
        <div class="flex items-center justify-between pt-2 border-t border-slate-100">
          <select data-mytask-status="${t.id}" class="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white cursor-pointer">
            <option value="Not Started" ${t.status === "Not Started" ? "selected" : ""}>Not Started</option>
            <option value="In Progress" ${t.status === "In Progress" ? "selected" : ""}>In Progress</option>
            <option value="Done" ${t.status === "Done" ? "selected" : ""}>Done</option>
          </select>
          <button type="button" data-open-evidence="${t.id}" class="px-3 py-1.5 rounded-lg bg-[#2563EB] text-white text-xs font-semibold cursor-pointer">
            Evidence &amp; History (${evCount})
          </button>
        </div>
      </div>`;
    })
    .join("");

  container.querySelectorAll("[data-mytask-status]").forEach((sel) => {
    sel.addEventListener("change", () => updateGroupTaskStatus(sel.dataset.mytaskStatus, sel.value));
  });
  container.querySelectorAll("[data-open-evidence]").forEach((btn) => {
    btn.addEventListener("click", () => openEvidenceModal(btn.dataset.openEvidence));
  });
}


// =========================================================================
// MODULE 6: CONTRIBUTION ANALYTICS DASHBOARD
// =========================================================================
function computeGroupContributionData(group) {
  if (!group) return { members: [], totalTasks: 0, completedTasks: 0, groupCompletionPct: 0 };
  const tasks = state.groupTasks.filter((t) => t.groupId === group.id);
  const roster = group.members && group.members.length > 0
    ? group.members
    : [{ uid: state.user?.uid || "guest", name: state.profile.displayName || "Student" }];

  const memberStats = roster.map((m) => {
    const mTasks = tasks.filter((t) => t.assigneeId === m.uid || t.assigneeName === m.name);
    const total = mTasks.length;
    const completed = mTasks.filter((t) => t.status === "Done").length;
    const overdue = mTasks.filter((t) => isOverdue(t.deadline, t.status)).length;
    const pending = Math.max(0, total - completed);
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return {
      uid: m.uid,
      name: m.name,
      total,
      completed,
      pending,
      overdue,
      pct
    };
  });

  const totalTasks = tasks.length;
  const completedTasks = tasks.filter((t) => t.status === "Done").length;
  const groupCompletionPct = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

  return { members: memberStats, totalTasks, completedTasks, groupCompletionPct };
}

function renderContribution() {
  const select = document.getElementById("contributionGroupSelect");
  const cardsEl = document.getElementById("contributionMembersCards");
  const tableEl = document.getElementById("contributionTableBody");
  if (!select || !cardsEl || !tableEl) return;

  if (state.groups.length === 0) {
    select.innerHTML = `<option value="">No groups available</option>`;
    document.getElementById("contribGroupCompletionPct").textContent = "0%";
    document.getElementById("contribGroupCompletionBar").style.width = "0%";
    document.getElementById("contribTotalTasks").textContent = "0";
    document.getElementById("contribCompletedSubtext").textContent = "0 completed";
    document.getElementById("contribMemberCount").textContent = "0";
    cardsEl.innerHTML = `<div class="col-span-full bg-white rounded-2xl p-8 border border-slate-200/80 text-center text-xs text-slate-500">Create or join a group to view member contribution analytics.</div>`;
    tableEl.innerHTML = "";
    renderCharts();
    return;
  }

  const currentVal = select.value && state.groups.some((g) => g.id === select.value)
    ? select.value
    : state.selectedGroupId || state.groups[0].id;

  select.innerHTML = state.groups
    .map((g) => `<option value="${g.id}" ${g.id === currentVal ? "selected" : ""}>${escapeHtml(g.name)}</option>`)
    .join("");

  const group = state.groups.find((g) => g.id === select.value) || state.groups[0];
  const stats = computeGroupContributionData(group);

  document.getElementById("contribGroupCompletionPct").textContent = `${stats.groupCompletionPct}%`;
  document.getElementById("contribGroupCompletionBar").style.width = `${stats.groupCompletionPct}%`;
  document.getElementById("contribTotalTasks").textContent = String(stats.totalTasks);
  document.getElementById("contribCompletedSubtext").textContent = `${stats.completedTasks} completed`;
  document.getElementById("contribMemberCount").textContent = String(stats.members.length);

  cardsEl.innerHTML = stats.members
    .map(
      (m) => `
      <div class="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm space-y-3">
        <div class="flex items-center justify-between">
          <div class="font-bold text-sm text-[#14213D]">${escapeHtml(m.name)}</div>
          <span class="text-sm font-extrabold text-[#2563EB]">${m.pct}%</span>
        </div>
        <div class="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
          <div class="h-full bg-[#2563EB] rounded-full transition-all duration-500" style="width: ${m.pct}%"></div>
        </div>
        <div class="grid grid-cols-4 gap-2 text-center pt-1 text-xs">
          <div class="bg-slate-50 rounded-lg p-1.5"><div class="font-bold text-[#14213D]">${m.total}</div><div class="text-[10px] text-slate-500">Assigned</div></div>
          <div class="bg-emerald-50 rounded-lg p-1.5"><div class="font-bold text-emerald-700">${m.completed}</div><div class="text-[10px] text-emerald-600">Done</div></div>
          <div class="bg-amber-50 rounded-lg p-1.5"><div class="font-bold text-amber-700">${m.pending}</div><div class="text-[10px] text-amber-600">Pending</div></div>
          <div class="bg-rose-50 rounded-lg p-1.5"><div class="font-bold text-rose-700">${m.overdue}</div><div class="text-[10px] text-rose-600">Overdue</div></div>
        </div>
      </div>`
    )
    .join("");

  tableEl.innerHTML = stats.members
    .map(
      (m) => `
      <tr>
        <td class="py-3 px-4 font-semibold text-[#14213D]">${escapeHtml(m.name)}</td>
        <td class="py-3 px-4">${m.total}</td>
        <td class="py-3 px-4 text-emerald-600 font-semibold">${m.completed}</td>
        <td class="py-3 px-4 text-amber-600">${m.pending}</td>
        <td class="py-3 px-4 text-rose-600">${m.overdue}</td>
        <td class="py-3 px-4 font-bold text-[#2563EB]">${m.pct}%</td>
      </tr>`
    )
    .join("");

  renderCharts();
}


// =========================================================================
// DASHBOARD & CHARTS RENDERING
// =========================================================================
function renderDashboard() {
  const total = state.assignments.length;
  const completed = state.assignments.filter((a) => a.status === "Done").length;
  const overdue = state.assignments.filter((a) => isOverdue(a.deadline, a.status)).length;
  const pending = Math.max(0, total - completed);

  document.getElementById("kpiTotalAssignments").textContent = String(total);
  document.getElementById("kpiPendingAssignments").textContent = String(pending);
  document.getElementById("kpiCompletedAssignments").textContent = String(completed);
  document.getElementById("kpiOverdueAssignments").textContent = String(overdue);

  const rate = total > 0 ? Math.round((completed / total) * 100) : 0;
  document.getElementById("sidebarCompletionRate").textContent = `${rate}%`;
  document.getElementById("sidebarCompletionBar").style.width = `${rate}%`;

  // Upcoming Deadlines
  const upcomingEl = document.getElementById("dashboardUpcomingList");
  if (upcomingEl) {
    const upcoming = state.assignments
      .filter((a) => a.status !== "Done")
      .sort((a, b) => new Date(a.deadline) - new Date(b.deadline))
      .slice(0, 4);
    upcomingEl.innerHTML =
      upcoming.length === 0
        ? `<p class="text-xs text-slate-400 py-4">No upcoming pending deadlines.</p>`
        : upcoming
            .map((a) => {
              const over = isOverdue(a.deadline, a.status);
              return `
              <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-xs font-bold text-[#14213D] truncate">${escapeHtml(a.title)}</div>
                  <div class="text-[11px] text-slate-500">${escapeHtml(a.courseCode)}</div>
                </div>
                <span class="text-[11px] font-semibold shrink-0 ${over ? "text-rose-600" : "text-[#2563EB]"}">${formatDateTime(a.deadline)}</span>
              </div>`;
            })
            .join("");
  }

  // My Assigned Tasks preview
  const myTasksEl = document.getElementById("dashboardMyTasksList");
  if (myTasksEl) {
    const uid = state.user?.uid || "guest";
    const mine = state.groupTasks
      .filter((t) => (t.assigneeId === uid || t.assigneeName === state.profile.displayName) && t.status !== "Done")
      .slice(0, 4);
    myTasksEl.innerHTML =
      mine.length === 0
        ? `<p class="text-xs text-slate-400 py-4">No open sub-tasks assigned to you.</p>`
        : mine
            .map(
              (t) => `
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-bold text-[#14213D] truncate">${escapeHtml(t.title)}</div>
                <div class="text-[11px] text-slate-500">Due ${formatDateTime(t.deadline)}</div>
              </div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 shrink-0">${escapeHtml(t.status)}</span>
            </div>`
            )
            .join("");
  }

  // My Groups preview
  const groupsEl = document.getElementById("dashboardGroupsList");
  if (groupsEl) {
    groupsEl.innerHTML =
      state.groups.length === 0
        ? `<p class="text-xs text-slate-400 py-4">Not in any academic group yet.</p>`
        : state.groups
            .slice(0, 4)
            .map(
              (g) => `
            <div class="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-bold text-[#14213D] truncate">${escapeHtml(g.name)}</div>
                <div class="text-[11px] text-slate-500">${(g.members || []).length} member(s) • Code ${escapeHtml(g.inviteCode)}</div>
              </div>
              <button type="button" data-jump-group="${g.id}" class="text-xs font-semibold text-[#2563EB] hover:underline shrink-0 cursor-pointer">Open</button>
            </div>`
            )
            .join("");

    groupsEl.querySelectorAll("[data-jump-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedGroupId = btn.dataset.jumpGroup;
        switchView("groups");
        renderGroups();
      });
    });
  }

  // Activity Feed
  const feedEl = document.getElementById("dashboardActivityFeed");
  if (feedEl) {
    feedEl.innerHTML =
      state.activities.length === 0
        ? `<p class="text-xs text-slate-400 py-4">No workspace activity recorded yet.</p>`
        : state.activities
            .slice(0, 8)
            .map(
              (act) => `
            <div class="py-3 flex items-center justify-between gap-3 text-xs">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-2 h-2 rounded-full bg-[#2563EB] shrink-0"></span>
                <span class="text-slate-700 truncate"><strong class="text-[#14213D]">${escapeHtml(act.actorName)}</strong> — ${escapeHtml(act.text)}</span>
              </div>
              <span class="text-[11px] text-slate-400 shrink-0">${formatDateTime(act.createdAt)}</span>
            </div>`
            )
            .join("");
  }

  renderCharts();
}

function renderCharts() {
  const doughnutCtx = document.getElementById("statusDoughnutChart")?.getContext("2d");
  if (doughnutCtx) {
    const notStarted = state.assignments.filter((a) => a.status === "Not Started").length;
    const inProgress = state.assignments.filter((a) => a.status === "In Progress").length;
    const done = state.assignments.filter((a) => a.status === "Done").length;
    if (charts.statusDoughnut) charts.statusDoughnut.destroy();
    charts.statusDoughnut = new Chart(doughnutCtx, {
      type: "doughnut",
      data: {
        labels: ["Not Started", "In Progress", "Done"],
        datasets: [
          {
            data: [notStarted, inProgress, done],
            backgroundColor: ["#94A3B8", "#2563EB", "#10B981"],
            borderWidth: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom" } }
      }
    });
  }

  const barCtx = document.getElementById("courseBarChart")?.getContext("2d");
  if (barCtx) {
    const courseCounts = {};
    state.assignments.forEach((a) => {
      const code = a.courseCode || "GEN";
      courseCounts[code] = (courseCounts[code] || 0) + 1;
    });
    const labels = Object.keys(courseCounts);
    const values = Object.values(courseCounts);
    if (charts.courseBar) charts.courseBar.destroy();
    charts.courseBar = new Chart(barCtx, {
      type: "bar",
      data: {
        labels: labels.length ? labels : ["No Courses"],
        datasets: [
          {
            label: "Assignments",
            data: values.length ? values : [0],
            backgroundColor: "#2563EB",
            borderRadius: 8
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } },
        plugins: { legend: { display: false } }
      }
    });
  }

  const contribCtx = document.getElementById("contributionComparisonChart")?.getContext("2d");
  if (contribCtx && state.groups.length > 0) {
    const selId = document.getElementById("contributionGroupSelect")?.value || state.selectedGroupId || state.groups[0].id;
    const grp = state.groups.find((g) => g.id === selId) || state.groups[0];
    const stats = computeGroupContributionData(grp);
    if (charts.contributionBar) charts.contributionBar.destroy();
    charts.contributionBar = new Chart(contribCtx, {
      type: "bar",
      data: {
        labels: stats.members.map((m) => m.name),
        datasets: [
          {
            label: "Total Assigned",
            data: stats.members.map((m) => m.total),
            backgroundColor: "#14213D",
            borderRadius: 6
          },
          {
            label: "Completed",
            data: stats.members.map((m) => m.completed),
            backgroundColor: "#2563EB",
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } }
      }
    });
  }
}


// =========================================================================
// NOTIFICATIONS & SETTINGS RENDERING
// =========================================================================
function renderNotifications() {
  const listEl = document.getElementById("notificationsListContainer");
  if (!listEl) return;
  const filtered = state.notifications.filter(
    (n) => state.notifCategory === "ALL" || n.category === state.notifCategory
  );

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="bg-white rounded-2xl p-10 border border-slate-200/80 text-center">
        <p class="text-sm font-bold text-[#14213D]">No notifications in this category</p>
        <p class="text-xs text-slate-500 mt-1">Deadline reminders (3d, 1d, same day) and group updates appear here.</p>
      </div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (n) => `
      <div data-mark-read="${n.id}" class="bg-white rounded-2xl p-4 border ${n.read ? "border-slate-200/70 opacity-75" : "border-[#2563EB]/40 bg-blue-50/20"} shadow-sm flex items-start justify-between gap-3 cursor-pointer">
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            ${!n.read ? `<span class="w-2 h-2 rounded-full bg-[#2563EB]"></span>` : ""}
            <span class="text-sm font-bold text-[#14213D]">${escapeHtml(n.title)}</span>
            <span class="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(n.category || "alert")}</span>
          </div>
          <p class="text-xs text-slate-600">${escapeHtml(n.message)}</p>
        </div>
        <span class="text-[11px] text-slate-400 shrink-0">${formatDateTime(n.createdAt)}</span>
      </div>`
    )
    .join("");

  listEl.querySelectorAll("[data-mark-read]").forEach((el) => {
    el.addEventListener("click", () => markNotificationRead(el.dataset.markRead));
  });
}

function updateBadges() {
  const unread = state.notifications.filter((n) => !n.read).length;
  const hBadge = document.getElementById("headerUnreadBadge");
  const sBadge = document.getElementById("sidebarUnreadBadge");
  if (hBadge) {
    hBadge.textContent = String(unread);
    hBadge.classList.toggle("hidden", unread === 0);
  }
  if (sBadge) {
    sBadge.textContent = String(unread);
    sBadge.classList.toggle("hidden", unread === 0);
  }

  document.getElementById("sidebarAssignmentCount").textContent = String(state.assignments.length);
  document.getElementById("sidebarGroupCount").textContent = String(state.groups.length);
  const uid = state.user?.uid || "guest";
  const myTasksCount = state.groupTasks.filter(
    (t) => (t.assigneeId === uid || t.assigneeName === state.profile.displayName) && t.status !== "Done"
  ).length;
  document.getElementById("sidebarMyTaskCount").textContent = String(myTasksCount);
}

function renderProfileHeaderAndSettings() {
  const avatarUrl = getAvatarUrl(state.profile);
  document.getElementById("headerAvatar").src = avatarUrl;
  document.getElementById("settingsAvatarPreview").src = avatarUrl;
  document.getElementById("headerUserName").textContent = state.profile.displayName || "Student";
  document.getElementById("headerUserEmail").textContent = state.profile.email || "";
  document.getElementById("headerUniversitySub").textContent =
    `${state.profile.university || "University"}${state.profile.department ? ` • ${state.profile.department}` : ""}`;

  document.getElementById("welcomeHeading").textContent = `Welcome back, ${state.profile.displayName || "Student"}`;
  document.getElementById("welcomeSubtext").textContent =
    `${state.profile.university || "Academic Workspace"} • ${state.profile.department || "Plan Together. Work Smarter. Finish on Time."}`;

  document.getElementById("settingsName").value = state.profile.displayName || "";
  document.getElementById("settingsMatric").value = state.profile.matricId || "";
  document.getElementById("settingsUniversity").value = state.profile.university || "";
  document.getElementById("settingsDepartment").value = state.profile.department || "";

  document.getElementById("prefRemind3Days").checked = state.profile.reminders?.threeDays !== false;
  document.getElementById("prefRemind1Day").checked = state.profile.reminders?.oneDay !== false;
  document.getElementById("prefRemindToday").checked = state.profile.reminders?.deadlineDay !== false;
}

function renderAll() {
  renderProfileHeaderAndSettings();
  renderDashboard();
  renderAssignments();
  renderGroups();
  renderMyTasks();
  renderContribution();
  renderNotifications();
  updateBadges();
}

// =========================================================================
// INITIALIZATION
// =========================================================================
function initWorkspaceEvents() {
  document.getElementById("headerNewAssignmentBtn")?.addEventListener("click", () => openAssignmentModal());
  document.getElementById("openCreateAssignmentModalBtn")?.addEventListener("click", () => openAssignmentModal());
  document.getElementById("assignmentForm")?.addEventListener("submit", saveAssignment);

  document.getElementById("assignmentSearchInput")?.addEventListener("input", renderAssignments);
  document.getElementById("assignmentStatusFilter")?.addEventListener("change", renderAssignments);
  document.getElementById("assignmentPriorityFilter")?.addEventListener("change", renderAssignments);

  document.getElementById("openCreateGroupModalBtn")?.addEventListener("click", () => openModal("createGroupModal"));
  document.getElementById("openJoinGroupModalBtn")?.addEventListener("click", () => openModal("joinGroupModal"));
  document.getElementById("createGroupForm")?.addEventListener("submit", createGroup);
  document.getElementById("joinGroupForm")?.addEventListener("submit", joinGroupByCode);
  document.getElementById("createGroupAssignmentForm")?.addEventListener("submit", createGroupAssignment);
  document.getElementById("createSubTaskForm")?.addEventListener("submit", createSubTask);
  document.getElementById("evidenceUploadForm")?.addEventListener("submit", handleEvidenceSubmit);
  document.getElementById("myTasksStatusFilter")?.addEventListener("change", renderMyTasks);
  document.getElementById("contributionGroupSelect")?.addEventListener("change", renderContribution);

  document.getElementById("runReminderCheckBtn")?.addEventListener("click", () => scanDeadlineReminders(true));
  document.getElementById("seedDataBtn")?.addEventListener("click", loadSampleAcademicData);

  // Notification filters & actions
  document.querySelectorAll(".notif-cat-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.notifCategory = btn.dataset.notifCat;
      document.querySelectorAll(".notif-cat-btn").forEach((b) => {
        const active = b.dataset.notifCat === state.notifCategory;
        b.className = `notif-cat-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
          active ? "bg-[#2563EB] text-white" : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
        }`;
      });
      renderNotifications();
    });
  });

  document.getElementById("markAllReadBtn")?.addEventListener("click", markAllNotificationsRead);

  document.getElementById("enablePushBtn")?.addEventListener("click", async () => {
    if (!("Notification" in window)) {
      return showToast("Browser notifications are not supported here.", "warning");
    }
    const perm = await Notification.requestPermission();
    showToast(perm === "granted" ? "Browser alerts enabled while Veltask is open." : "Permission not granted.", "info");
  });

  // Settings
  document.getElementById("settingsAvatarInput")?.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const ok = await run("Uploading profile picture...", async () => {
      const up = await uploadFile(file, "avatar");
      await api("profile", { method: "PATCH", body: { photoURL: up.url } });
    });
    if (ok) showToast("Profile picture updated!", "success");
    e.target.value = "";
  });

  document.getElementById("profileSettingsForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      displayName: document.getElementById("settingsName").value.trim(),
      matricId: document.getElementById("settingsMatric").value.trim(),
      university: document.getElementById("settingsUniversity").value.trim(),
      department: document.getElementById("settingsDepartment").value.trim()
    };
    const ok = await run("Saving profile...", () => api("profile", { method: "PATCH", body }));
    if (ok) showToast("University profile saved!", "success");
  });

  document.getElementById("themeSelect")?.addEventListener("change", async (e) => {
    const theme = e.target.value;
    applyTheme(theme);
    try { await api("profile", { method: "PATCH", body: { theme } }); } catch {}
  });

  document.getElementById("savePreferencesBtn")?.addEventListener("click", async () => {
    const reminders = {
      threeDays: document.getElementById("prefRemind3Days").checked,
      oneDay: document.getElementById("prefRemind1Day").checked,
      deadlineDay: document.getElementById("prefRemindToday").checked
    };
    const ok = await run("Saving preferences...", () => api("profile", { method: "PATCH", body: { reminders } }));
    if (ok) showToast("Reminder preferences saved!", "success");
  });

  document.getElementById("changePasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const currentPassword = document.getElementById("currentPasswordInput").value;
    const p1 = document.getElementById("newPasswordInput").value;
    const p2 = document.getElementById("confirmNewPasswordInput").value;
    if (p1.length < 8 || p1 !== p2) {
      return showToast("Passwords must match and be at least 8 characters.", "error");
    }
    const form = e.target;
    const ok = await run("Updating password...", () =>
      api("auth/change-password", { method: "POST", body: { currentPassword, newPassword: p1 } }),
      { sync: false }
    );
    if (ok) {
      form.reset();
      showToast("Password updated successfully!", "success");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.user) refresh({ silent: true });
  });
}

async function boot() {
  initNavigationEvents();
  initAuthEvents();
  initWorkspaceEvents();

  const params = new URLSearchParams(location.search);
  if (params.has("verified")) {
    showToast(params.get("verified") === "1" ? "Email verified. Thank you!" : "That verification link is invalid or expired.", params.get("verified") === "1" ? "success" : "error");
    history.replaceState({}, "", location.pathname);
  }
  if (params.has("reset")) openModal("resetPasswordModal");

  setLoading(true, "Loading Veltask...");
  try {
    await enterApp();
  } catch {
    showAuthView(); // not signed in
  } finally {
    setLoading(false);
  }
}

boot();
