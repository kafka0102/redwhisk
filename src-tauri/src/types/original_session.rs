use serde::{Deserialize, Serialize};

use super::agent_session_original::OriginalSessionUnavailableReason;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetOriginalSessionAvailabilityInput {
    pub project_id: i64,
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OriginalSessionAvailabilityResponse {
    pub session_id: i64,
    pub unavailable_reason: Option<OriginalSessionUnavailableReason>,
}
