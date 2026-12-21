use rusqlite::{params, Transaction};

use super::AgentSessionRepository;

impl AgentSessionRepository<'_> {
    pub fn set_startup_model_snapshot_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        startup_model: Option<&str>,
        startup_model_display_name: Option<&str>,
    ) -> rusqlite::Result<()> {
        transaction.execute(
            "UPDATE agent_sessions
             SET startup_model = ?1,
                 startup_model_display_name = ?2
             WHERE id = ?3 AND del = 0",
            params![startup_model, startup_model_display_name, session_id],
        )?;
        Ok(())
    }
}
