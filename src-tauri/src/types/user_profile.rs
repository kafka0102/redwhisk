use serde::{Deserialize, Serialize};

/// 用户档案变更事件名（跨窗 UI 同步）。
pub const USER_PROFILE_CHANGED_EVENT: &str = "user-profile-changed";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfileRecord {
    pub id: i64,
    pub name: String,
    pub avatar_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateUserProfileInput {
    pub name: Option<String>,
    pub avatar_source_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfileChangedEvent {
    pub profile_id: i64,
    pub name: String,
    pub avatar_path: Option<String>,
}
