//! Agent Session 生命周期深 module：以 Session 展示形式快照选传输 adapter。
//! service 负责 DB 事务与业务规则；runtime 分流细节在此收口（架构候选 #3）。

mod display_mode;
mod inject;
mod observe;

pub(crate) use display_mode::{
    parse_session_display_mode, runtime_transport_from_raw, RuntimeTransport, SessionDisplayMode,
};
pub(crate) use inject::{
    inject_prompt, inject_prompt_with_wake, InjectRuntimePorts, InjectWakePorts,
};
pub(crate) use observe::read_timeline_for_session_with_options;
#[cfg(test)]
pub(crate) use observe::{
    read_timeline_for_session, read_timeline_for_session_with_bounds,
    read_timeline_for_session_with_bounds_and_broadcaster,
};
