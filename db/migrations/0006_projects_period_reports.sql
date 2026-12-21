-- Lightweight project grouping and week/month fact reports.
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  color TEXT NOT NULL DEFAULT '#7aa86b',
  sort_index DOUBLE PRECISION NOT NULL DEFAULT 0,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_projects_user_active
  ON projects(user_id, archived_at, sort_index, created_at);

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_user_project
  ON tasks(user_id, project_id) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_projects_updated ON projects;
CREATE TRIGGER trg_projects_updated
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS period_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_type TEXT NOT NULL CHECK (period_type IN ('week', 'month')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  content_md TEXT NOT NULL,
  generated_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  edited BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, period_type, period_start),
  CHECK (period_end > period_start)
);

CREATE INDEX IF NOT EXISTS idx_period_reports_user_period
  ON period_reports(user_id, period_type, period_start DESC);

DROP TRIGGER IF EXISTS trg_period_reports_updated ON period_reports;
CREATE TRIGGER trg_period_reports_updated
  BEFORE UPDATE ON period_reports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
