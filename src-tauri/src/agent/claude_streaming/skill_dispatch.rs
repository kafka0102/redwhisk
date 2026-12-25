use std::collections::HashSet;
use std::sync::Arc;

use serde_json::Value;

use super::session::{
    build_claude_args, format_unexpected_exit_error, handle_message, handle_process_exit,
    should_emit_turn_failed_on_process_exit, timeline_event, user_message_timeline_item,
    ClaudeSessionHandle,
};
use super::transport::{ClaudeStreamingError, ClaudeTransport};
use super::user_input::{
    build_stream_json_user_event, build_stream_json_user_event_from_parts, has_image_attachment,
};
use crate::agent::skill_prompt::{scan_resolved_skill_spans, ResolvedSkillMention};
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::AgentStreamEvent;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeSkillDispatchPlan {
    pub leading_text: Option<String>,
    pub command_text: Option<String>,
    pub use_stream_json_input: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ClaudeWirePayload {
    pub use_stream_json_input: bool,
    pub cli_prompt: String,
    pub stream_json_event: Option<Value>,
}

pub fn plan_claude_skill_dispatch(
    text: &str,
    available_skills: &[ResolvedSkillMention],
) -> ClaudeSkillDispatchPlan {
    let spans = scan_resolved_skill_spans(text, available_skills);
    if spans.is_empty() {
        return ClaudeSkillDispatchPlan {
            leading_text: Some(text.to_string()),
            command_text: None,
            use_stream_json_input: false,
        };
    }

    let last = &spans[spans.len() - 1];
    let trailing = &text[last.end..];
    let command_trailing = if trailing.trim().is_empty() {
        ""
    } else {
        trailing
    };
    let command_text = format!("/{}{}", last.skill.name, command_trailing);

    let mut rewritten_prefix = String::with_capacity(last.start);
    let mut cursor = 0;
    for span in &spans[..spans.len() - 1] {
        rewritten_prefix.push_str(&text[cursor..span.start]);
        rewritten_prefix.push('/');
        rewritten_prefix.push_str(&span.skill.name);
        cursor = span.end;
    }
    rewritten_prefix.push_str(&text[cursor..last.start]);
    let trimmed_prefix = rewritten_prefix.trim_end();

    let mut seen_disabled = HashSet::new();
    let mut disabled_notes = Vec::new();
    for span in &spans {
        if span.skill.disable_model_invocation
            && seen_disabled.insert(span.skill.name.to_ascii_lowercase())
        {
            disabled_notes.push(format!(
                "[User explicitly invoked skill '${}'. Follow instructions at: {}]",
                span.skill.name, span.skill.path
            ));
        }
    }

    let leading_text = match (
        !trimmed_prefix.trim().is_empty(),
        !disabled_notes.is_empty(),
    ) {
        (true, true) => Some(format!("{trimmed_prefix}\n{}", disabled_notes.join("\n"))),
        (true, false) => Some(trimmed_prefix.to_string()),
        (false, true) => Some(disabled_notes.join("\n")),
        (false, false) => None,
    };

    let use_stream_json_input = leading_text.is_some();
    ClaudeSkillDispatchPlan {
        leading_text,
        command_text: Some(command_text),
        use_stream_json_input,
    }
}

pub fn build_claude_wire_payload(
    text: &str,
    attachments: &[AgentMessageAttachment],
    skills: &[ResolvedSkillMention],
) -> Result<ClaudeWirePayload, String> {
    let plan = plan_claude_skill_dispatch(text, skills);
    match plan.command_text {
        Some(command_text) => {
            let use_stream_json_input = plan.use_stream_json_input || !attachments.is_empty();
            let stream_json_event = if use_stream_json_input {
                Some(build_stream_json_user_event_from_parts(
                    plan.leading_text.as_deref(),
                    attachments,
                    Some(command_text.as_str()),
                    &command_text,
                )?)
            } else {
                None
            };
            Ok(ClaudeWirePayload {
                use_stream_json_input,
                cli_prompt: command_text,
                stream_json_event,
            })
        }
        None => {
            let use_stream_json_input = has_image_attachment(attachments);
            let stream_json_event = if use_stream_json_input {
                Some(build_stream_json_user_event(text, attachments)?)
            } else {
                None
            };
            Ok(ClaudeWirePayload {
                use_stream_json_input,
                cli_prompt: text.to_string(),
                stream_json_event,
            })
        }
    }
}

pub(super) fn send_message_with_context(
    handle: &ClaudeSessionHandle,
    text: String,
    attachments: Vec<AgentMessageAttachment>,
    resolved_skills: &[ResolvedSkillMention],
) -> Result<(), ClaudeStreamingError> {
    let (session_id, model) = {
        let state = handle
            .state
            .lock()
            .map_err(|_| ClaudeStreamingError::Protocol("session lock poisoned".into()))?;
        (state.session_id.clone(), state.current_model.clone())
    };

    let payload = build_claude_wire_payload(&text, &attachments, resolved_skills)
        .map_err(ClaudeStreamingError::Protocol)?;
    let mut args = handle.config.spawn_overrides.extra_args.clone();
    args.extend(build_claude_args(
        &payload.cli_prompt,
        session_id.as_deref(),
        model.as_deref(),
        payload.use_stream_json_input,
    ));
    let transport = ClaudeTransport::spawn_with_env(
        &handle.config.binary,
        &args,
        Some(&handle.config.cwd),
        &handle.config.spawn_overrides.extra_env,
    )?;
    if let Some(event) = payload.stream_json_event {
        transport.write_line(&event)?;
        transport.close_stdin();
    }

    let turn_id = handle.reset_turn_for_new_message()?;
    let user_event = timeline_event(&turn_id, user_message_timeline_item(&turn_id, text));
    #[cfg(test)]
    if let Ok(mut log) = handle.emitted_events.lock() {
        log.push(user_event.clone());
    }
    handle.config.broadcaster.emit_stream_event(
        handle.config.project_id,
        handle.config.session_id,
        user_event,
    );
    handle.config.broadcaster.emit_stream_event(
        handle.config.project_id,
        handle.config.session_id,
        AgentStreamEvent::TurnStarted {
            turn_id: turn_id.clone(),
        },
    );

    let state = Arc::clone(&handle.state);
    let config = handle.config.clone();
    let turn_id_for_handler = turn_id.clone();
    transport.set_message_handler(Arc::new(move |value| {
        handle_message(&state, &config, &turn_id_for_handler, value);
    }));

    let state_for_eof = Arc::clone(&handle.state);
    let config_for_eof = handle.config.clone();
    let turn_id_for_eof = turn_id;
    let rx = transport.subscribe_eof();
    let stderr_for_eof = transport.stderr_tail_handle();
    std::thread::spawn(move || {
        if let Ok(reason) = rx.recv() {
            let finalized = handle_process_exit(&state_for_eof, &reason);
            if should_emit_turn_failed_on_process_exit(finalized, &reason) {
                let stderr = stderr_for_eof.stderr_tail();
                config_for_eof.broadcaster.emit_stream_event(
                    config_for_eof.project_id,
                    config_for_eof.session_id,
                    AgentStreamEvent::TurnFailed {
                        turn_id: turn_id_for_eof,
                        error: format_unexpected_exit_error(&reason, &stderr),
                        code: None,
                    },
                );
            }
        }
    });

    if let Ok(mut guard) = handle.transport.lock() {
        *guard = Some(transport);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session::AgentAttachmentKind;

    fn skill(name: &str, path: &str, disable_model_invocation: bool) -> ResolvedSkillMention {
        ResolvedSkillMention {
            name: name.to_string(),
            path: path.to_string(),
            disable_model_invocation,
        }
    }

    #[test]
    fn single_leading_skill_produces_command_text_without_leading_text() {
        let skills = vec![skill("tdd", "/repo/.claude/skills/tdd/SKILL.md", false)];
        let plan = plan_claude_skill_dispatch("$tdd fix bug", &skills);
        assert_eq!(plan.leading_text, None);
        assert_eq!(plan.command_text.as_deref(), Some("/tdd fix bug"));
        assert!(!plan.use_stream_json_input);

        let payload = build_claude_wire_payload("  $tdd fix bug", &[], &skills).expect("payload");
        assert!(!payload.use_stream_json_input);
        assert_eq!(payload.cli_prompt, "/tdd fix bug");
        assert!(payload.stream_json_event.is_none());
    }

    #[test]
    fn leading_prose_with_multiple_skills_splits_last_skill_and_forces_stream_json() {
        let skills = vec![
            skill("alpha", "/repo/.claude/skills/alpha/SKILL.md", false),
            skill("beta", "/repo/.claude/skills/beta/SKILL.md", false),
        ];
        let payload =
            build_claude_wire_payload("Please run $alpha first then $beta arg1", &[], &skills)
                .expect("payload");
        assert!(payload.use_stream_json_input);
        let event = payload.stream_json_event.expect("stream-json event");
        let blocks = event["message"]["content"]
            .as_array()
            .expect("content array");
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "Please run /alpha first then");
        assert_eq!(blocks[1]["type"], "text");
        assert_eq!(blocks[1]["text"], "/beta arg1");
    }

    #[test]
    fn appends_english_instruction_path_when_disable_model_invocation_is_true() {
        let skills = vec![skill(
            "secret",
            "/repo/.claude/skills/secret/SKILL.md",
            true,
        )];
        let plan = plan_claude_skill_dispatch("Check this with $secret", &skills);
        let leading = plan.leading_text.expect("leading text");
        assert!(leading.contains("Check this with"));
        assert!(leading.contains("/repo/.claude/skills/secret/SKILL.md"));
        assert_eq!(plan.command_text.as_deref(), Some("/secret"));
        assert!(plan.use_stream_json_input);

        let solo_plan = plan_claude_skill_dispatch("$secret run", &skills);
        let solo_leading = solo_plan.leading_text.expect("solo leading text");
        assert!(solo_leading.contains("/repo/.claude/skills/secret/SKILL.md"));
        assert_eq!(solo_plan.command_text.as_deref(), Some("/secret run"));
        assert!(solo_plan.use_stream_json_input);
    }

    #[test]
    fn non_image_attachment_with_single_skill_still_forces_stream_json() {
        let skills = vec![skill("tdd", "/repo/.claude/skills/tdd/SKILL.md", false)];
        let attachments = vec![AgentMessageAttachment {
            path: "/tmp/spec.pdf".into(),
            display_name: "spec.pdf".into(),
            kind: AgentAttachmentKind::Pdf,
        }];
        let payload = build_claude_wire_payload("$tdd review attachment", &attachments, &skills)
            .expect("payload");
        assert!(payload.use_stream_json_input);
        let event = payload.stream_json_event.expect("event");
        let blocks = event["message"]["content"].as_array().expect("blocks");
        assert_eq!(blocks.len(), 2);
        assert!(blocks[0]["text"]
            .as_str()
            .unwrap()
            .contains("/tmp/spec.pdf"));
        assert_eq!(blocks[1]["text"], "/tdd review attachment");
    }

    #[test]
    fn no_resolved_skills_keeps_non_image_cli_prompt_mode() {
        let payload =
            build_claude_wire_payload("plain $unknown prompt", &[], &[]).expect("payload");
        assert!(!payload.use_stream_json_input);
        assert_eq!(payload.cli_prompt, "plain $unknown prompt");
        assert!(payload.stream_json_event.is_none());
    }

    #[test]
    fn trailing_whitespace_only_is_trimmed_while_arguments_are_preserved() {
        let skills = vec![skill("tdd", "/repo/.claude/skills/tdd/SKILL.md", false)];

        let trimmed_plan = plan_claude_skill_dispatch("$tdd   ", &skills);
        assert_eq!(trimmed_plan.leading_text, None);
        assert_eq!(trimmed_plan.command_text, Some("/tdd".to_string()));
        assert!(!trimmed_plan.use_stream_json_input);

        let args_plan = plan_claude_skill_dispatch("$tdd fix", &skills);
        assert_eq!(args_plan.leading_text, None);
        assert_eq!(args_plan.command_text, Some("/tdd fix".to_string()));
        assert!(!args_plan.use_stream_json_input);
    }

    #[test]
    fn repeated_disabled_skill_emits_instruction_note_once() {
        let skills = vec![skill(
            "secret",
            "/repo/.claude/skills/secret/SKILL.md",
            true,
        )];
        let expected_note = "[User explicitly invoked skill '$secret'. Follow instructions at: /repo/.claude/skills/secret/SKILL.md]";

        for input in ["$secret then $secret", "$secret then $SECRET"] {
            let plan = plan_claude_skill_dispatch(input, &skills);
            let leading = plan.leading_text.expect("leading text");
            assert_eq!(leading.matches(expected_note).count(), 1, "input: {input}");
            assert_eq!(plan.command_text, Some("/secret".to_string()));
            assert!(plan.use_stream_json_input);
        }
    }
}

#[cfg(test)]
#[path = "skill_dispatch_tests.rs"]
mod dispatch_tests;
