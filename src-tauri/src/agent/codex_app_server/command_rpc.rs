use serde_json::{json, Value};

use super::client::{text_user_input, CodexAppServerClient, TurnInput, TurnStartParams};
use super::session::{
    no_steerable_turn_message, now_ms, steer_rejection_is_missing_turn, CodexSessionHandle,
};
use super::transport::CodexAppServerError;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::skill_prompt::ResolvedSkillMention;
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodexSlashCommand {
    Compact,
    Review { instructions: Option<String> },
}

pub fn skill_user_input(name: &str, path: &str) -> Value {
    json!({
        "type": "skill",
        "name": name,
        "path": path,
    })
}

pub fn build_turn_input_with_skills(
    text: String,
    attachments: &[AgentMessageAttachment],
    skills: &[ResolvedSkillMention],
) -> TurnInput {
    let base = super::session::build_turn_input(text, attachments);
    if skills.is_empty() {
        return base;
    }
    let mut blocks = match base {
        TurnInput::Text(raw) => vec![text_user_input(&raw)],
        TurnInput::Blocks(blocks) => blocks,
    };
    for skill in skills {
        blocks.push(skill_user_input(&skill.name, &skill.path));
    }
    TurnInput::Blocks(blocks)
}

pub fn parse_codex_slash_command(text: &str) -> Option<CodexSlashCommand> {
    let trimmed = text.trim();
    if !trimmed.starts_with('/') {
        return None;
    }
    let (command, rest) = match trimmed.find(char::is_whitespace) {
        Some(idx) => (&trimmed[..idx], trimmed[idx..].trim()),
        None => (trimmed, ""),
    };
    match command {
        "/compact" => Some(CodexSlashCommand::Compact),
        "/review" => Some(CodexSlashCommand::Review {
            instructions: (!rest.is_empty()).then(|| rest.to_string()),
        }),
        _ => None,
    }
}

pub fn dispatch_codex_slash_command(
    client: &CodexAppServerClient,
    thread_id: &str,
    command: CodexSlashCommand,
    raw_text: String,
    broadcaster: &AgentEventBroadcaster,
    project_id: i64,
    session_id: i64,
) -> Result<AgentStreamEvent, CodexAppServerError> {
    match command {
        CodexSlashCommand::Compact => {
            client
                .transport()
                .request("thread/compact/start", json!({ "threadId": thread_id }))?;
        }
        CodexSlashCommand::Review { instructions } => {
            let target = match instructions {
                Some(instructions) => json!({ "type": "custom", "instructions": instructions }),
                None => json!({ "type": "uncommittedChanges" }),
            };
            client.transport().request(
                "review/start",
                json!({
                    "threadId": thread_id,
                    "delivery": "inline",
                    "target": target,
                }),
            )?;
        }
    }

    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::UserMessage {
            text: raw_text,
            message_id: None,
            attachments: Vec::new(),
        },
        turn_id: None,
        seq: 0,
        timestamp: now_ms(),
    };
    broadcaster.emit_stream_event(project_id, session_id, event.clone());
    Ok(event)
}

pub(super) fn send_message_with_skills(
    handle: &CodexSessionHandle,
    text: String,
    attachments: Vec<AgentMessageAttachment>,
    skills: &[ResolvedSkillMention],
) -> Result<(), CodexAppServerError> {
    let (thread_id, model, effort, mode) = {
        let state = handle
            .state
            .lock()
            .map_err(|_| CodexAppServerError::Protocol("session lock poisoned".into()))?;
        (
            state.thread_id.clone(),
            state.model.clone(),
            state.effort.clone(),
            state.current_mode,
        )
    };
    let thread_id = thread_id
        .ok_or_else(|| CodexAppServerError::Protocol("session has no threadId yet".into()))?;

    if let Some(command) = parse_codex_slash_command(&text) {
        let event = dispatch_codex_slash_command(
            &handle.client,
            &thread_id,
            command,
            text,
            &handle.config.broadcaster,
            handle.config.project_id,
            handle.config.session_id,
        )?;
        #[cfg(test)]
        if let Ok(mut log) = handle.emitted_events.lock() {
            log.push(event);
        }
        #[cfg(not(test))]
        let _ = event;
        return Ok(());
    }

    let params = TurnStartParams {
        thread_id,
        input: build_turn_input_with_skills(text, &attachments, skills),
        model,
        effort,
        approval_policy: mode.approval_policy().to_string(),
        sandbox_policy: mode.sandbox_policy(),
        cwd: Some(handle.config.cwd.clone()),
        developer_instructions: None,
    };
    handle.client.turn_start(&params)?;
    Ok(())
}

pub(super) fn steer_turn_raw(
    handle: &CodexSessionHandle,
    text: String,
    attachments: Vec<AgentMessageAttachment>,
    skills: &[ResolvedSkillMention],
) -> Result<(), CodexAppServerError> {
    if parse_codex_slash_command(&text).is_some() {
        return Err(CodexAppServerError::Protocol(
            "slash commands cannot be steered into an active turn".into(),
        ));
    }
    let (thread_id, turn_id) = {
        let state = handle
            .state
            .lock()
            .map_err(|_| CodexAppServerError::Protocol("session lock poisoned".into()))?;
        (state.thread_id.clone(), state.current_turn_id.clone())
    };
    let (thread_id, turn_id) = thread_id
        .filter(|thread_id| !thread_id.is_empty())
        .zip(turn_id.filter(|turn_id| !turn_id.is_empty()))
        .ok_or_else(|| CodexAppServerError::Protocol(no_steerable_turn_message().into()))?;
    handle.client.turn_steer(
        &thread_id,
        &turn_id,
        &build_turn_input_with_skills(text, &attachments, skills),
    )
}

pub(super) fn map_codex_steer_error(error: CodexAppServerError) -> AgentSessionError {
    match error {
        CodexAppServerError::Protocol(message) if message == no_steerable_turn_message() => {
            AgentSessionError::NoSteerableTurn
        }
        CodexAppServerError::ServerError { message }
            if steer_rejection_is_missing_turn(&message) =>
        {
            AgentSessionError::NoSteerableTurn
        }
        other => AgentSessionError::SteerRejected(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session::AgentAttachmentKind;

    #[test]
    fn build_turn_input_with_skills_preserves_text_when_empty_and_appends_skill_blocks_after_images(
    ) {
        let plain = build_turn_input_with_skills("hello".into(), &[], &[]);
        assert!(matches!(plain, TurnInput::Text(ref t) if t == "hello"));

        let attachments = vec![AgentMessageAttachment {
            path: "/tmp/shot.png".into(),
            display_name: "shot.png".into(),
            kind: AgentAttachmentKind::Image,
        }];
        let skills = vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.agents/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }];

        let blocks = match build_turn_input_with_skills("use $tdd".into(), &attachments, &skills) {
            TurnInput::Blocks(b) => b,
            TurnInput::Text(_) => panic!("expected TurnInput::Blocks"),
        };

        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "use $tdd");
        assert_eq!(blocks[1]["type"], "localImage");
        assert_eq!(blocks[1]["path"], "/tmp/shot.png");
        assert_eq!(
            blocks[2],
            json!({
                "type": "skill",
                "name": "tdd",
                "path": "/repo/.agents/skills/tdd/SKILL.md"
            })
        );
    }

    #[test]
    fn build_turn_input_with_skills_converts_plain_text_to_blocks_when_skills_non_empty() {
        let skills = vec![ResolvedSkillMention {
            name: "review".into(),
            path: "/repo/.agents/skills/review/SKILL.md".into(),
            disable_model_invocation: false,
        }];
        let blocks = match build_turn_input_with_skills("run $review".into(), &[], &skills) {
            TurnInput::Blocks(b) => b,
            TurnInput::Text(_) => panic!("expected TurnInput::Blocks"),
        };
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["text"], "run $review");
        assert_eq!(
            blocks[1],
            json!({ "type": "skill", "name": "review", "path": "/repo/.agents/skills/review/SKILL.md" })
        );
    }

    #[test]
    fn parse_codex_slash_command_handles_compact_review_and_rejects_paths_or_non_leading() {
        assert_eq!(
            parse_codex_slash_command("/compact"),
            Some(CodexSlashCommand::Compact)
        );
        assert_eq!(
            parse_codex_slash_command("  /compact  "),
            Some(CodexSlashCommand::Compact)
        );
        assert_eq!(
            parse_codex_slash_command("/review"),
            Some(CodexSlashCommand::Review { instructions: None })
        );
        assert_eq!(
            parse_codex_slash_command("/review check error paths"),
            Some(CodexSlashCommand::Review {
                instructions: Some("check error paths".into()),
            })
        );
        assert_eq!(parse_codex_slash_command("run /compact"), None);
        assert_eq!(parse_codex_slash_command("/review/foo"), None);
        assert_eq!(parse_codex_slash_command("/unknown"), None);
    }

    #[test]
    fn build_turn_input_with_skills_skips_empty_text_when_attachments_present() {
        let attachments = vec![AgentMessageAttachment {
            path: "/tmp/shot.png".into(),
            display_name: "shot.png".into(),
            kind: AgentAttachmentKind::Image,
        }];
        let skills = vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.agents/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }];

        let without_skill = match build_turn_input_with_skills("".into(), &attachments, &[]) {
            TurnInput::Blocks(b) => b,
            TurnInput::Text(_) => panic!("expected TurnInput::Blocks"),
        };
        assert_eq!(without_skill.len(), 1);
        assert_eq!(without_skill[0]["type"], "localImage");

        let with_skill = match build_turn_input_with_skills("   ".into(), &attachments, &skills) {
            TurnInput::Blocks(b) => b,
            TurnInput::Text(_) => panic!("expected TurnInput::Blocks"),
        };
        assert_eq!(with_skill.len(), 2);
        assert_eq!(with_skill[0]["type"], "localImage");
        assert_eq!(with_skill[1]["type"], "skill");
    }
}

#[cfg(test)]
#[path = "command_rpc_tests.rs"]
mod rpc_tests;
