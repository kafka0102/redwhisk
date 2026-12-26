//! Scoped broadcaster injection and transparent wake helper for `Effect::InjectCommitPrompt`.

use std::cell::RefCell;
use std::path::Path;
use std::sync::Arc;

use rusqlite::Connection;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
#[cfg(test)]
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::errors::CommandError;

thread_local! {
    static COMPLETION_BROADCASTER: RefCell<Option<AgentEventBroadcaster>> = const { RefCell::new(None) };
    #[cfg(test)]
    static COMPLETION_WAKE_FACTORY: RefCell<Option<Arc<dyn AgentSessionProviderFactory>>> = const { RefCell::new(None) };
}

struct CompletionBroadcasterGuard(Option<AgentEventBroadcaster>);

impl Drop for CompletionBroadcasterGuard {
    fn drop(&mut self) {
        COMPLETION_BROADCASTER.with(|slot| {
            *slot.borrow_mut() = self.0.take();
        });
    }
}

pub(crate) fn with_completion_broadcaster<T>(
    broadcaster: &AgentEventBroadcaster,
    op: impl FnOnce() -> T,
) -> T {
    let previous =
        COMPLETION_BROADCASTER.with(|slot| slot.borrow_mut().replace(broadcaster.clone()));
    let _guard = CompletionBroadcasterGuard(previous);
    op()
}

fn current_completion_broadcaster() -> Option<AgentEventBroadcaster> {
    COMPLETION_BROADCASTER.with(|slot| slot.borrow().clone())
}

#[cfg(test)]
struct CompletionWakeFactoryGuard(Option<Arc<dyn AgentSessionProviderFactory>>);

#[cfg(test)]
impl Drop for CompletionWakeFactoryGuard {
    fn drop(&mut self) {
        COMPLETION_WAKE_FACTORY.with(|slot| {
            *slot.borrow_mut() = self.0.take();
        });
    }
}

#[cfg(test)]
pub(crate) fn with_completion_wake_factory<T>(
    factory: Arc<dyn AgentSessionProviderFactory>,
    op: impl FnOnce() -> T,
) -> T {
    let previous = COMPLETION_WAKE_FACTORY.with(|slot| slot.borrow_mut().replace(factory));
    let _guard = CompletionWakeFactoryGuard(previous);
    op()
}

#[cfg(test)]
fn current_completion_wake_factory() -> Option<Arc<dyn AgentSessionProviderFactory>> {
    COMPLETION_WAKE_FACTORY.with(|slot| slot.borrow().clone())
}

pub(super) fn resolve_commit_prompt_handle(
    connection: &Connection,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    agent_registry: &AgentSessionRegistry,
) -> Result<Option<Arc<dyn AgentSessionHandle>>, CommandError> {
    if let Some(live) = agent_registry.get(session_id) {
        agent_registry.touch_activity(session_id);
        return Ok(Some(live));
    }
    if !agent_registry.is_hibernated(session_id) {
        return Ok(None);
    }
    let broadcaster = current_completion_broadcaster().ok_or_else(|| {
        crate::features::agent_session::commands::no_structured_session_error(session_id)
    })?;
    let agent_service =
        crate::features::agent_session::commands::build_agent_session_service(connection);
    #[cfg(test)]
    let woke = {
        let factory = current_completion_wake_factory().unwrap_or_else(|| {
            Arc::new(crate::agent::provider_factory::DefaultAgentSessionProviderFactory)
        });
        crate::features::agent_session::transparent_wake::ensure_structured_handle_or_wake_with_factory(
            &agent_service,
            data_dir,
            project_id,
            session_id,
            agent_registry,
            &broadcaster,
            factory.as_ref(),
        )?
    };
    #[cfg(not(test))]
    let woke = crate::features::agent_session::transparent_wake::ensure_structured_handle_or_wake(
        &agent_service,
        data_dir,
        project_id,
        session_id,
        agent_registry,
        &broadcaster,
    )?;
    Ok(Some(woke))
}
