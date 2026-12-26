use super::*;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::types::agent_session::AgentAttachmentKind;
use crate::types::errors::CommandErrorCode;

#[test]
fn send_and_steer_reject_double_empty_and_allow_attachment_only() {
    let temp = tempdir().expect("tempdir");
    let data_dir = temp.path().join("data");
    let repo_a = temp.path().join("repo-a");
    let repo_b = temp.path().join("repo-b");
    create_git_repo(&repo_a);
    create_git_repo(&repo_b);
    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);

    let db = open_db(&data_dir);
    seed_two_projects(&db.connection, &repo_a, &repo_b, &script);
    let svc = service(&db.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let empty_skills = AgentSkillIndex::default();

    let standalone = svc
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 2,
                agent_profile_id: 103,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &FakeFactory,
        )
        .expect("start standalone");

    let send_empty_err = svc
        .send_agent_message(
            SendAgentMessageInput {
                project_id: 2,
                session_id: standalone.session_id,
                message: "   ".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect_err("send with blank text and no attachments must fail");
    assert_eq!(
        send_empty_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );

    let steer_empty_err = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 2,
                session_id: standalone.session_id,
                message: "\n\t".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect_err("steer with blank text and no attachments must fail");
    assert_eq!(
        steer_empty_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );

    let sample_attachment = AgentMessageAttachment {
        path: "/tmp/agent-attachments/1/a.png".to_string(),
        display_name: "a.png".to_string(),
        kind: AgentAttachmentKind::Image,
    };
    svc.send_agent_message(
        SendAgentMessageInput {
            project_id: 2,
            session_id: standalone.session_id,
            message: "".to_string(),
            attachments: vec![sample_attachment.clone()],
        },
        &registry,
        &empty_skills,
    )
    .expect("send with empty text and attachment must succeed");
    assert_eq!(
        AgentSessionStandaloneRepository::new(&db.connection)
            .title_source_for_session(standalone.session_id)
            .expect("title source")
            .as_deref(),
        Some("placeholder")
    );
    let record = AgentSessionRepository::new(&db.connection)
        .find_by_id(standalone.session_id)
        .expect("find session")
        .expect("session row");
    assert_eq!(record.title, None);

    svc.steer_agent_turn(
        SendAgentMessageInput {
            project_id: 2,
            session_id: standalone.session_id,
            message: "  ".to_string(),
            attachments: vec![sample_attachment],
        },
        &registry,
        &empty_skills,
    )
    .expect("steer with blank text and attachment must succeed");

    svc.send_agent_message(
        SendAgentMessageInput {
            project_id: 2,
            session_id: standalone.session_id,
            message: "hello".to_string(),
            attachments: Vec::new(),
        },
        &registry,
        &empty_skills,
    )
    .expect("send with text and no attachments must succeed");

    svc.steer_agent_turn(
        SendAgentMessageInput {
            project_id: 2,
            session_id: standalone.session_id,
            message: "steer text".to_string(),
            attachments: Vec::new(),
        },
        &registry,
        &empty_skills,
    )
    .expect("steer with text and no attachments must succeed");
}
