-- IDs retired by full replace import. Old clients/offline queues must not
-- re-insert these IDs after the account dataset has been rebuilt with mapped IDs.
CREATE TABLE IF NOT EXISTS retired_task_ids (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'import_replace',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, task_id)
);

CREATE INDEX IF NOT EXISTS idx_retired_task_ids_user_reason
  ON retired_task_ids(user_id, reason);
