-- SQLite 3.51 partial-index matcher proves `status = 'sending'` implies `OR`, not `IN (...)`.
CREATE INDEX IF NOT EXISTS idx_outbox_status_updated_at
ON issue_sync_outbox(status, updated_at)
WHERE status = 'pending' OR status = 'sending';
