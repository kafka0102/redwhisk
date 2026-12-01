use crate::agent::command_verifier::AgentCommandVerifyError;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

/// 将命令校验错误映射为稳定英文 `CommandError` 与结构化 `@type = AgentCommandCheck` 详情。
pub(super) fn map_agent_command_verify_error(error: AgentCommandVerifyError) -> CommandError {
    match error {
        AgentCommandVerifyError::Unavailable(cause) => CommandError::new(
            CommandErrorCode::AgentCommandUnavailable,
            "Agent command is unavailable.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause)),
        AgentCommandVerifyError::TypeMismatch {
            expected,
            detected,
            version_output,
        } => {
            let mut detail = ErrorDetail::new("AgentCommandCheck")
                .with_value("expectedAgentType", expected.as_db_str())
                .with_value("detectedAgentType", detected.as_db_str());
            if let Some(output) = version_output {
                detail = detail.with_value("versionOutput", output);
            }
            CommandError::new(
                CommandErrorCode::AgentCommandUnavailable,
                "Agent command does not match the selected agent type.",
            )
            .with_reason("agentCommandTypeMismatch")
            .with_detail(detail)
        }
        AgentCommandVerifyError::Unrecognized {
            expected,
            version_output,
        } => {
            let mut detail = ErrorDetail::new("AgentCommandCheck")
                .with_value("expectedAgentType", expected.as_db_str());
            if let Some(output) = version_output {
                detail = detail.with_value("versionOutput", output);
            }
            CommandError::new(
                CommandErrorCode::AgentCommandUnavailable,
                "Could not verify that the command belongs to the selected agent type.",
            )
            .with_reason("agentCommandUnrecognized")
            .with_detail(detail)
        }
        AgentCommandVerifyError::ProbeFailed { expected, cause } => CommandError::new(
            CommandErrorCode::AgentCommandUnavailable,
            "Failed to verify agent command.",
        )
        .with_reason("agentCommandProbeFailed")
        .with_detail(
            ErrorDetail::new("AgentCommandCheck")
                .with_value("expectedAgentType", expected.as_db_str()),
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause)),
    }
}
