-- Veltask schema for Neon Postgres. Safe to run repeatedly.

CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  display_name    TEXT NOT NULL DEFAULT 'Student',
  matric_id       TEXT NOT NULL DEFAULT '',
  university      TEXT NOT NULL DEFAULT 'University',
  department      TEXT NOT NULL DEFAULT '',
  photo_url       TEXT NOT NULL DEFAULT '',
  theme           TEXT NOT NULL DEFAULT 'light',
  remind_3d       BOOLEAN NOT NULL DEFAULT TRUE,
  remind_1d       BOOLEAN NOT NULL DEFAULT TRUE,
  remind_0d       BOOLEAN NOT NULL DEFAULT TRUE,
  email_verified  BOOLEAN NOT NULL DEFAULT FALSE,
  is_demo         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

-- Admin support (safe on existing databases)
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

-- Email verification and password reset tokens (only the SHA-256 hash is stored)
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assignments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_code  TEXT NOT NULL,
  course_name  TEXT NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  deadline     TIMESTAMPTZ NOT NULL,
  priority     TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low','Medium','High','Urgent')),
  status       TEXT NOT NULL DEFAULT 'Not Started' CHECK (status IN ('Not Started','In Progress','Done')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assignments_user_idx ON assignments (user_id, deadline);

CREATE TABLE IF NOT EXISTS groups (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL,
  course       TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  invite_code  TEXT NOT NULL UNIQUE,
  created_by   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id   UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user_idx ON group_members (user_id);

CREATE TABLE IF NOT EXISTS group_assignments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id     UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  deadline     TIMESTAMPTZ NOT NULL,
  created_by   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_assignments_group_idx ON group_assignments (group_id);

CREATE TABLE IF NOT EXISTS group_tasks (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id             UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  group_assignment_id  UUID NOT NULL REFERENCES group_assignments(id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  assignee_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deadline             TIMESTAMPTZ NOT NULL,
  status               TEXT NOT NULL DEFAULT 'Not Started' CHECK (status IN ('Not Started','In Progress','Done')),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_tasks_group_idx ON group_tasks (group_id);
CREATE INDEX IF NOT EXISTS group_tasks_assignee_idx ON group_tasks (assignee_id);

CREATE TABLE IF NOT EXISTS task_history (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     UUID NOT NULL REFERENCES group_tasks(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  actor_name  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_history_task_idx ON task_history (task_id, created_at);

CREATE TABLE IF NOT EXISTS evidence (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id           UUID NOT NULL REFERENCES group_tasks(id) ON DELETE CASCADE,
  group_id          UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  note              TEXT NOT NULL,
  url               TEXT NOT NULL DEFAULT '',
  file_name         TEXT NOT NULL DEFAULT '',
  uploaded_by       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uploaded_by_name  TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evidence_task_idx ON evidence (task_id);

CREATE TABLE IF NOT EXISTS activities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id    UUID REFERENCES groups(id) ON DELETE CASCADE,
  actor_name  TEXT NOT NULL,
  text        TEXT NOT NULL,
  category    TEXT NOT NULL DEFAULT 'general',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activities_user_idx ON activities (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activities_group_idx ON activities (group_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  message      TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'deadline',
  dedupe_key   TEXT,
  read         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_idx ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
