pub mod git_fetcher;
pub mod hash;
pub mod installer;
pub mod lifecycle;
mod staging;
pub mod zip_extractor;
mod zip_io;

#[cfg(test)]
mod content_and_delete_tests;
#[cfg(test)]
mod git_and_lifecycle_tests;
#[cfg(test)]
mod skill_team_impact_tests;
#[cfg(test)]
mod zip_security_tests;

pub const MAX_SKILL_ARCHIVE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_SKILL_ARCHIVE_FILES: usize = 500;
