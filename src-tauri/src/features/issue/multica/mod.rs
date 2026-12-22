pub mod client;
mod http;
mod parse;
pub mod redlines;
pub(crate) mod sync;
mod sync_upsert;
pub mod types;

pub use client::{MulticaClient, MulticaTrackerClient};
pub use redlines::ensure_progress_card_header;

#[cfg(test)]
mod multica_client_tests;
#[cfg(test)]
mod multica_closed_reconcile_tests;
#[cfg(test)]
mod multica_outbox_link_tests;
#[cfg(test)]
mod multica_redlines_tests;
#[cfg(test)]
mod multica_sync_tests;
