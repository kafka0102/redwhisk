use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{
    AgentSkillRecord, AgentSkillScope, AgentSkillsUpdatedEvent, ListAgentSkillsInput,
    RefreshAgentSkillsInput,
};

#[test]
fn skill_command_inputs_deserialize_with_and_without_workspace_path() {
    let list_omitted: ListAgentSkillsInput =
        serde_json::from_str(r#"{"agentType":"codex","projectId":7}"#)
            .expect("list input without workspacePath");
    assert_eq!(
        list_omitted,
        ListAgentSkillsInput {
            agent_type: Some(AgentType::Codex),
            project_id: Some(7),
            workspace_path: None,
        }
    );

    let list_with_ws: ListAgentSkillsInput = serde_json::from_str(
        r#"{"agentType":"antigravity","projectId":7,"workspacePath":"/repo/.worktrees/wt-1"}"#,
    )
    .expect("list input with workspacePath");
    assert_eq!(
        list_with_ws,
        ListAgentSkillsInput {
            agent_type: Some(AgentType::Antigravity),
            project_id: Some(7),
            workspace_path: Some("/repo/.worktrees/wt-1".to_string()),
        }
    );

    let refresh_omitted: RefreshAgentSkillsInput =
        serde_json::from_str(r#"{"projectId":7}"#).expect("refresh without workspacePath");
    assert_eq!(
        refresh_omitted,
        RefreshAgentSkillsInput {
            project_id: Some(7),
            workspace_path: None,
        }
    );

    let refresh_with_ws: RefreshAgentSkillsInput =
        serde_json::from_str(r#"{"projectId":7,"workspacePath":"/repo/.worktrees/wt-1"}"#)
            .expect("refresh with workspacePath");
    assert_eq!(
        refresh_with_ws,
        RefreshAgentSkillsInput {
            project_id: Some(7),
            workspace_path: Some("/repo/.worktrees/wt-1".to_string()),
        }
    );

    let refresh_empty: RefreshAgentSkillsInput =
        serde_json::from_str(r#"{}"#).expect("refresh empty object");
    assert_eq!(
        refresh_empty,
        RefreshAgentSkillsInput {
            project_id: None,
            workspace_path: None,
        }
    );
}

#[test]
fn skill_record_and_updated_event_serialize_with_camel_case_fields() {
    let record = AgentSkillRecord {
        name: "review".to_string(),
        path: "/repo/.gemini/skills/review/SKILL.md".to_string(),
        agent_type: AgentType::Antigravity,
        scope: AgentSkillScope::Project,
        project_id: Some(7),
        source_root: "/repo/.gemini/skills".to_string(),
        description: Some("Review changes".to_string()),
        user_invocable: false,
        disable_model_invocation: true,
        overrides_global: true,
    };
    assert_eq!(
        serde_json::to_value(&record).expect("serialize skill record"),
        serde_json::json!({
            "name": "review",
            "path": "/repo/.gemini/skills/review/SKILL.md",
            "agentType": "antigravity",
            "scope": "project",
            "projectId": 7,
            "sourceRoot": "/repo/.gemini/skills",
            "description": "Review changes",
            "userInvocable": false,
            "disableModelInvocation": true,
            "overridesGlobal": true,
        })
    );

    let wt_event = AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Project,
        project_id: Some(7),
        workspace_path: Some("/repo/.worktrees/wt-1".to_string()),
    };
    assert_eq!(
        serde_json::to_value(&wt_event).expect("serialize worktree event"),
        serde_json::json!({
            "scope": "project",
            "projectId": 7,
            "workspacePath": "/repo/.worktrees/wt-1",
        })
    );

    let global_event = AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Global,
        project_id: None,
        workspace_path: None,
    };
    assert_eq!(
        serde_json::to_value(&global_event).expect("serialize global event"),
        serde_json::json!({
            "scope": "global",
            "projectId": null,
            "workspacePath": null,
        })
    );
}
