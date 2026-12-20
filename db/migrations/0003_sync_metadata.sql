ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS client_updated_at TIMESTAMPTZ;

UPDATE tasks
SET client_updated_at = updated_at
WHERE client_updated_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_user_client_updated
  ON tasks(user_id, client_updated_at);

-- 仅当业务字段或排序实际变化时刷新服务器 updated_at，避免同步轮询自我触发。
DROP TRIGGER IF EXISTS trg_tasks_updated ON tasks;
CREATE TRIGGER trg_tasks_updated
  BEFORE UPDATE ON tasks
  FOR EACH ROW
  WHEN (OLD IS DISTINCT FROM NEW)
  EXECUTE FUNCTION set_updated_at();
