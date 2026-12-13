use super::multi_session_launch_tests::{
    base_input, init_git_repo, make_service, seed_issue, setup_db,
    start_structured_issue_with_factory, OkProviderFactory,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::types::agent_session::{AgentSessionKind, StartAgentSessionInput};
use crate::types::issue::IssueStatus;

#[test]
fn planning_issue_allows_single_and_multi_session_launch() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    seed_issue(&conn, 1, 50, "planning");
    let single_ok = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        base_input(50),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("planning issue should allow single-session launch");
    assert!(single_ok.session_id > 0);
    let issue_single = IssueRepository::new(&conn)
        .find_by_id(50)
        .expect("find")
        .expect("issue");
    assert_eq!(issue_single.status, IssueStatus::Running);
    let single_actions = EventRepository::new(&conn)
        .list_issue_actions(50)
        .expect("actions");
    assert!(single_actions[0]
        .payload_json
        .contains("\"fromStatus\":\"planning\""));

    seed_issue(&conn, 1, 51, "planning");
    let multi_ok = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("node-plan".to_string()),
            ..base_input(51)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("planning issue should allow multi-session launch");
    assert!(multi_ok.session_id > 0);
    let issue_multi = IssueRepository::new(&conn)
        .find_by_id(51)
        .expect("find")
        .expect("issue");
    assert_eq!(issue_multi.status, IssueStatus::Running);
    let multi_actions = EventRepository::new(&conn)
        .list_issue_actions(51)
        .expect("actions");
    assert!(multi_actions[0]
        .payload_json
        .contains("\"fromStatus\":\"planning\""));
}
