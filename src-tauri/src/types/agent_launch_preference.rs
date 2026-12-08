use serde::{Deserialize, Serialize};

/// 全局「上次成功启动 Agent」偏好 DTO（跨项目记住最近一次成功启动的 Agent 配置与模型）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastUsedAgentLaunchPreference {
    pub agent_profile_id: Option<i64>,
    pub model_id: Option<String>,
}
