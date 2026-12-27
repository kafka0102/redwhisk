//! DeepSeek Harness 结构化会话（`dsh --profile acp`）。
//!
//! 不与 Grok 共用传输或映射：DeepSeek 的 chunk 是已提交块，不是逐字增量。

pub mod argv;
pub mod event_mapper;
mod handshake;
pub mod prompt;
pub mod session;
mod session_permission;
pub mod transport;

pub use session::{DeepSeekSessionConfig, DeepSeekSessionHandle};

#[cfg(test)]
#[path = "session_tests.rs"]
mod session_tests;

#[cfg(test)]
#[path = "session_tool_tests.rs"]
mod session_tool_tests;

#[cfg(test)]
#[path = "session_cancel_tests.rs"]
mod session_cancel_tests;

#[cfg(test)]
#[path = "session_permission_tests.rs"]
mod session_permission_tests;

#[cfg(test)]
#[path = "session_resume_tests.rs"]
mod session_resume_tests;

#[cfg(test)]
#[path = "session_image_tests.rs"]
mod session_image_tests;

#[cfg(test)]
#[path = "session_skill_prompt_tests.rs"]
mod session_skill_prompt_tests;

#[cfg(test)]
#[path = "session_throttle_tests.rs"]
mod session_throttle_tests;

#[cfg(test)]
#[path = "session_hibernation_tests.rs"]
mod session_hibernation_tests;

#[cfg(test)]
#[path = "session_attachment_tests.rs"]
mod session_attachment_tests;
