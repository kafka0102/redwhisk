use rusqlite::{params, Connection, OptionalExtension, Row};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutboxItemRecord {
    pub id: i64,
    pub issue_id: i64,
    pub link_id: i64,
    pub op: String,
    pub payload_json: String,
    pub idempotency_key: String,
    pub coalesce_key: Option<String>,
    pub status: String,
    pub attempts: i64,
    pub next_attempt_at: i64,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewOutboxItem<'a> {
    pub issue_id: i64,
    pub link_id: i64,
    pub op: &'a str,
    pub payload_json: &'a str,
    pub idempotency_key: &'a str,
    pub coalesce_key: Option<&'a str>,
    pub next_attempt_at: i64,
    pub now: i64,
}

pub struct IssueOutboxRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> IssueOutboxRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    /// 幂等入队：命中 `UNIQUE(link_id, idempotency_key)` 时忽略并返回 `Ok(None)`。
    pub fn enqueue_idempotent(&self, item: &NewOutboxItem<'_>) -> rusqlite::Result<Option<i64>> {
        let inserted = self.connection.execute(
            "INSERT INTO issue_sync_outbox (
                issue_id, link_id, op, payload_json, idempotency_key, coalesce_key,
                status, attempts, next_attempt_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7, ?8, ?8)
             ON CONFLICT(link_id, idempotency_key) DO NOTHING",
            params![
                item.issue_id,
                item.link_id,
                item.op,
                item.payload_json,
                item.idempotency_key,
                item.coalesce_key,
                item.next_attempt_at,
                item.now,
            ],
        )?;
        if inserted == 0 {
            return Ok(None);
        }
        Ok(Some(self.connection.last_insert_rowid()))
    }

    pub fn list_due_pending(
        &self,
        link_id: i64,
        now: i64,
        limit: i64,
    ) -> rusqlite::Result<Vec<OutboxItemRecord>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, issue_id, link_id, op, payload_json, idempotency_key, coalesce_key,
                    status, attempts, next_attempt_at, last_error, created_at, updated_at
             FROM issue_sync_outbox
             WHERE link_id = ?1 AND status = 'pending' AND next_attempt_at <= ?2
             ORDER BY next_attempt_at ASC, id ASC
             LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![link_id, now, limit], row_to_outbox)?;
        rows.collect()
    }

    pub fn list_for_issue(&self, issue_id: i64) -> rusqlite::Result<Vec<OutboxItemRecord>> {
        let mut stmt = self.connection.prepare(
            "SELECT id, issue_id, link_id, op, payload_json, idempotency_key, coalesce_key,
                    status, attempts, next_attempt_at, last_error, created_at, updated_at
             FROM issue_sync_outbox
             WHERE issue_id = ?1
             ORDER BY id ASC",
        )?;
        let rows = stmt.query_map(params![issue_id], row_to_outbox)?;
        rows.collect()
    }

    pub fn mark_sending(&self, id: i64, now: i64) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'sending', updated_at = ?2
             WHERE id = ?1",
            params![id, now],
        )?;
        Ok(())
    }

    pub fn requeue_stale_sending(&self, stale_before: i64, now: i64) -> rusqlite::Result<usize> {
        let has_stale: Option<i64> = self
            .connection
            .query_row(
                "SELECT 1 FROM issue_sync_outbox
                 WHERE status = 'sending' AND updated_at <= ?1
                 LIMIT 1",
                params![stale_before],
                |row| row.get(0),
            )
            .optional()?;
        if has_stale.is_none() {
            return Ok(0);
        }
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'pending', next_attempt_at = ?2, updated_at = ?2
             WHERE status = 'sending' AND updated_at <= ?1",
            params![stale_before, now],
        )
    }

    pub fn requeue_all_sending_on_startup(&self, now: i64) -> rusqlite::Result<usize> {
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'pending', next_attempt_at = ?1, updated_at = ?1
             WHERE status = 'sending'",
            params![now],
        )
    }

    pub fn mark_sent(&self, id: i64, now: i64) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'sent', last_error = NULL, updated_at = ?2
             WHERE id = ?1",
            params![id, now],
        )?;
        Ok(())
    }

    pub fn mark_failed(
        &self,
        id: i64,
        error: &str,
        next_attempt_at: i64,
        dead: bool,
        now: i64,
    ) -> rusqlite::Result<()> {
        let status = if dead { "dead" } else { "failed" };
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = ?1,
                 attempts = attempts + 1,
                 next_attempt_at = ?2,
                 last_error = ?3,
                 updated_at = ?4
             WHERE id = ?5",
            params![status, next_attempt_at, error, now, id],
        )?;
        Ok(())
    }

    pub fn pause_read_only_for_link(&self, link_id: i64, now: i64) -> rusqlite::Result<usize> {
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'paused_read_only', updated_at = ?2
             WHERE link_id = ?1 AND status IN ('pending', 'failed', 'sending')",
            params![link_id, now],
        )
    }

    pub fn resume_paused_for_link(&self, link_id: i64, now: i64) -> rusqlite::Result<usize> {
        self.connection.execute(
            "UPDATE issue_sync_outbox
             SET status = 'pending', next_attempt_at = ?2, updated_at = ?2
             WHERE link_id = ?1 AND status = 'paused_read_only'",
            params![link_id, now],
        )
    }

    pub fn retry_failed_for_issue(
        &self,
        issue_id: i64,
        link_id: Option<i64>,
        now: i64,
    ) -> rusqlite::Result<usize> {
        match link_id {
            Some(lid) => self.connection.execute(
                "UPDATE issue_sync_outbox
                 SET status = 'pending', next_attempt_at = ?3, updated_at = ?3
                 WHERE issue_id = ?1 AND link_id = ?2 AND status = 'failed'",
                params![issue_id, lid, now],
            ),
            None => self.connection.execute(
                "UPDATE issue_sync_outbox
                 SET status = 'pending', next_attempt_at = ?2, updated_at = ?2
                 WHERE issue_id = ?1 AND status = 'failed'",
                params![issue_id, now],
            ),
        }
    }

    pub fn upsert_comment_remote_post(
        &self,
        comment_id: i64,
        link_id: i64,
        remote_comment_id: &str,
        last_synced_hash: &str,
        remote_rev: Option<&str>,
        now: i64,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "INSERT INTO issue_comment_remote_posts (
                comment_id, link_id, remote_comment_id, last_synced_hash, remote_rev,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
             ON CONFLICT(comment_id, link_id) DO UPDATE SET
                remote_comment_id = excluded.remote_comment_id,
                last_synced_hash = excluded.last_synced_hash,
                remote_rev = excluded.remote_rev,
                updated_at = excluded.updated_at",
            params![
                comment_id,
                link_id,
                remote_comment_id,
                last_synced_hash,
                remote_rev,
                now,
            ],
        )?;
        Ok(())
    }

    pub fn find_comment_remote_post(
        &self,
        comment_id: i64,
        link_id: i64,
    ) -> rusqlite::Result<Option<String>> {
        self.connection
            .query_row(
                "SELECT remote_comment_id
                 FROM issue_comment_remote_posts
                 WHERE comment_id = ?1 AND link_id = ?2",
                params![comment_id, link_id],
                |row| row.get(0),
            )
            .optional()
    }
}

fn row_to_outbox(row: &Row<'_>) -> rusqlite::Result<OutboxItemRecord> {
    Ok(OutboxItemRecord {
        id: row.get(0)?,
        issue_id: row.get(1)?,
        link_id: row.get(2)?,
        op: row.get(3)?,
        payload_json: row.get(4)?,
        idempotency_key: row.get(5)?,
        coalesce_key: row.get(6)?,
        status: row.get(7)?,
        attempts: row.get(8)?,
        next_attempt_at: row.get(9)?,
        last_error: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}
