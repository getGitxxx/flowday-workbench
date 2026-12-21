-- Idempotency keys for offline/quick capture retries.
CREATE TABLE IF NOT EXISTS capture_requests (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_nonce TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, client_nonce)
);

CREATE INDEX IF NOT EXISTS idx_capture_requests_task
  ON capture_requests(task_id);
