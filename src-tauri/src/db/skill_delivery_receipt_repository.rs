use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};

use crate::types::saved_agent_skill::SkillSourceKind;

const RECEIPT_COLUMNS: &str = "id, session_id, skill_id, source_kind, skill_name, delivery_mode, materialized_path, byte_size, content_sha256, verified, created_at";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillDeliveryMode {
    PointerCli,
    CodexHome,
    WorktreeNativeFallback,
}

impl SkillDeliveryMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PointerCli => "pointer_cli",
            Self::CodexHome => "codex_home",
            Self::WorktreeNativeFallback => "worktree_native_fallback",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "pointer_cli" => Some(Self::PointerCli),
            "codex_home" => Some(Self::CodexHome),
            "worktree_native_fallback" => Some(Self::WorktreeNativeFallback),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillDeliveryReceiptRow {
    pub id: i64,
    pub session_id: i64,
    pub skill_id: Option<i64>,
    pub source_kind: SkillSourceKind,
    pub skill_name: String,
    pub delivery_mode: SkillDeliveryMode,
    pub materialized_path: Option<String>,
    pub byte_size: i64,
    pub content_sha256: String,
    pub verified: bool,
    pub created_at: i64,
}

pub struct NewSkillDeliveryReceipt<'a> {
    pub skill_id: Option<i64>,
    pub source_kind: SkillSourceKind,
    pub skill_name: &'a str,
    pub delivery_mode: SkillDeliveryMode,
    pub materialized_path: Option<&'a str>,
    pub byte_size: i64,
    pub content_sha256: &'a str,
    pub verified: bool,
}

pub struct SkillDeliveryReceiptRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> SkillDeliveryReceiptRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn insert_receipts(
        &self,
        session_id: i64,
        receipts: &[NewSkillDeliveryReceipt<'_>],
        now_ms: i64,
    ) -> rusqlite::Result<Vec<SkillDeliveryReceiptRow>> {
        let transaction = self.connection.unchecked_transaction()?;
        let inserted =
            Self::insert_receipts_in_transaction(&transaction, session_id, receipts, now_ms)?;
        transaction.commit()?;
        Ok(inserted)
    }

    pub fn insert_receipts_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        receipts: &[NewSkillDeliveryReceipt<'_>],
        now_ms: i64,
    ) -> rusqlite::Result<Vec<SkillDeliveryReceiptRow>> {
        if receipts.is_empty() {
            return Ok(Vec::new());
        }

        let mut rows = Vec::with_capacity(receipts.len());
        let mut insert_stmt = transaction.prepare(
            "INSERT INTO skill_delivery_receipts (
                session_id,
                skill_id,
                source_kind,
                skill_name,
                delivery_mode,
                materialized_path,
                byte_size,
                content_sha256,
                verified,
                created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        let select_sql = format!(
            "SELECT {RECEIPT_COLUMNS}
             FROM skill_delivery_receipts
             WHERE id = ?1"
        );
        let mut select_stmt = transaction.prepare(&select_sql)?;

        for receipt in receipts {
            insert_stmt.execute(params![
                session_id,
                receipt.skill_id,
                receipt.source_kind.as_str(),
                receipt.skill_name,
                receipt.delivery_mode.as_str(),
                receipt.materialized_path,
                receipt.byte_size,
                receipt.content_sha256,
                i64::from(receipt.verified),
                now_ms,
            ])?;
            let id = transaction.last_insert_rowid();
            let row = select_stmt.query_row(params![id], receipt_from_row)?;
            rows.push(row);
        }

        Ok(rows)
    }

    pub fn list_by_session_id(
        &self,
        session_id: i64,
    ) -> rusqlite::Result<Vec<SkillDeliveryReceiptRow>> {
        let sql = format!(
            "SELECT {RECEIPT_COLUMNS}
             FROM skill_delivery_receipts
             WHERE session_id = ?1
             ORDER BY id ASC"
        );
        let mut statement = self.connection.prepare(&sql)?;
        let rows = statement
            .query_map(params![session_id], receipt_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn delete_by_session_id(&self, session_id: i64) -> rusqlite::Result<usize> {
        self.connection.execute(
            "DELETE FROM skill_delivery_receipts WHERE session_id = ?1",
            params![session_id],
        )
    }
}

fn receipt_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillDeliveryReceiptRow> {
    let source_kind_raw: String = row.get(3)?;
    let source_kind = SkillSourceKind::from_db_str(&source_kind_raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            3,
            rusqlite::types::Type::Text,
            format!("invalid receipt source_kind: {source_kind_raw}").into(),
        )
    })?;
    let mode_raw: String = row.get(5)?;
    let delivery_mode = SkillDeliveryMode::from_db_str(&mode_raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            5,
            rusqlite::types::Type::Text,
            format!("invalid receipt delivery_mode: {mode_raw}").into(),
        )
    })?;
    let verified_raw: i64 = row.get(9)?;

    Ok(SkillDeliveryReceiptRow {
        id: row.get(0)?,
        session_id: row.get(1)?,
        skill_id: row.get(2)?,
        source_kind,
        skill_name: row.get(4)?,
        delivery_mode,
        materialized_path: row.get(6)?,
        byte_size: row.get(7)?,
        content_sha256: row.get(8)?,
        verified: verified_raw != 0,
        created_at: row.get(10)?,
    })
}

#[cfg(test)]
#[path = "skill_delivery_receipt_repository_tests.rs"]
mod tests;
