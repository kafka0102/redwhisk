use serde_json::json;

use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::commands::build_agent_session_service;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::SendAgentMessageInput;
use crate::types::errors::CommandError;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, SteerWorkflowRunNodeInput, SteerWorkflowRunNodeResponse,
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowSteerDeliveryMode,
};

use super::runtime_events::{
    emit_workflow_issue_timeline_changed, emit_workflow_progress_event,
    emit_workflow_project_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, open_db, persistence_err, validation_err,
};
use super::sanitize::sanitize_event_payload;

fn supports_native_steer(agent_type: AgentType) -> bool {
    matches!(
        agent_type,
        AgentType::Codex | AgentType::Antigravity | AgentType::Grok
    )
}

impl WorkflowEngineService<'_> {
    pub fn steer_run_node(
        &self,
        input: SteerWorkflowRunNodeInput,
        agent_skills: &AgentSkillIndex,
    ) -> Result<SteerWorkflowRunNodeResponse, CommandError> {
        let trimmed_message = input.message.trim();
        if trimmed_message.is_empty() {
            return Err(validation_err(
                "workflowSteerMessageRequired",
                "Steer message cannot be empty.",
            ));
        }

        let lock = self.runtime.run_lock(input.run_id);
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, input.run_id)?;

        if detail.run.status != WorkflowRunStatus::Running {
            return Err(validation_err(
                "workflowInvalidRunState",
                "Workflow run is not in a running state.",
            ));
        }

        let node = detail
            .nodes
            .iter()
            .find(|n| n.node_id == input.node_id)
            .ok_or_else(|| {
                validation_err("workflowNodeNotFound", "Workflow node was not found.")
            })?;

        if node.status != WorkflowRunNodeStatus::Running {
            return Err(validation_err(
                "workflowNodeNotRunning",
                "Workflow node is not currently running.",
            ));
        }

        if !matches!(
            node.node_type,
            WorkflowNodeType::Agent | WorkflowNodeType::Interactive
        ) {
            return Err(validation_err(
                "workflowNodeNotSteerable",
                "Only running agent or interactive nodes can be steered.",
            ));
        }

        let session_id = node.session_id.ok_or_else(|| {
            validation_err(
                "workflowNodeSessionMissing",
                "Workflow node has no active session.",
            )
        })?;

        let session_repo = AgentSessionRepository::new(&db.connection);
        let session = session_repo
            .find_by_id(session_id)
            .map_err(persistence_err)?
            .ok_or_else(|| {
                validation_err(
                    "workflowNodeSessionMissing",
                    "Workflow node session was not found.",
                )
            })?;

        if session.display_mode != "json" {
            return Err(validation_err(
                "workflowSteerRequiresStructuredSession",
                "Workflow node session must use structured json display mode to steer.",
            ));
        }

        let agent_type = AgentProfileRepository::new(&db.connection)
            .find_profile_by_id(session.agent_profile_id)
            .map_err(persistence_err)?
            .map(|p| p.agent_type)
            .or_else(|| node.agent_type_snapshot.clone())
            .ok_or_else(|| {
                validation_err(
                    "workflowSteerUnsupported",
                    "This agent provider does not support mid-turn steering.",
                )
            })?;

        let native_supported = supports_native_steer(agent_type);
        let attachment_count = input.attachments.len();
        let send_input = SendAgentMessageInput {
            project_id: detail.run.project_id,
            session_id,
            message: trimmed_message.to_string(),
            attachments: input.attachments,
        };
        let agent_service = build_agent_session_service(&db.connection);

        let (delivery_mode, has_issue) = match node.node_type {
            WorkflowNodeType::Agent => {
                if !native_supported {
                    return Err(validation_err(
                        "workflowSteerUnsupported",
                        "This agent provider does not support mid-turn steering.",
                    ));
                }
                let has_issue = agent_service.steer_agent_turn(
                    send_input,
                    self.agent_registry,
                    agent_skills,
                )?;
                (WorkflowSteerDeliveryMode::Steered, has_issue)
            }
            WorkflowNodeType::Interactive => {
                if native_supported {
                    match agent_service.steer_agent_turn(
                        send_input.clone(),
                        self.agent_registry,
                        agent_skills,
                    ) {
                        Ok(has_issue) => (WorkflowSteerDeliveryMode::Steered, has_issue),
                        Err(err) if err.reason.as_deref() == Some("noSteerableTurn") => {
                            let (_title_updated, has_issue) = agent_service
                                .send_agent_message_with_wake(
                                    send_input,
                                    self.data_dir,
                                    self.agent_registry,
                                    self.broadcaster,
                                    agent_skills,
                                )?;
                            (WorkflowSteerDeliveryMode::Sent, has_issue)
                        }
                        Err(err) => return Err(err),
                    }
                } else {
                    if self.agent_registry.get(session_id).is_some()
                        && session_repo
                            .is_turn_in_progress(session_id)
                            .map_err(persistence_err)?
                    {
                        return Err(validation_err(
                            "workflowSteerUnsupported",
                            "This agent provider does not support mid-turn steering.",
                        ));
                    }
                    let (_title_updated, has_issue) = agent_service.send_agent_message_with_wake(
                        send_input,
                        self.data_dir,
                        self.agent_registry,
                        self.broadcaster,
                        agent_skills,
                    )?;
                    (WorkflowSteerDeliveryMode::Sent, has_issue)
                }
            }
            WorkflowNodeType::Script
            | WorkflowNodeType::Approval
            | WorkflowNodeType::SubWorkflow
            | WorkflowNodeType::ChildIssues => unreachable!(),
        };

        let delivered_at = current_epoch_millis()?;
        let delivery_mode_str = match delivery_mode {
            WorkflowSteerDeliveryMode::Steered => "steered",
            WorkflowSteerDeliveryMode::Sent => "sent",
        };
        let payload = sanitize_event_payload(json!({
            "message": trimmed_message,
            "targetMemberName": node.member_name_snapshot,
            "targetNodeName": node.name,
            "sessionId": session_id,
            "deliveryMode": delivery_mode_str,
            "deliveredAt": delivered_at,
            "attachmentCount": attachment_count,
        }));

        let event = WorkflowRunRepository::new(&db.connection)
            .append_event(&NewWorkflowRunEventRecord {
                run_id: detail.run.id,
                issue_id: detail.run.issue_id,
                project_id: detail.run.project_id,
                node_id: Some(node.node_id.clone()),
                event_type: WorkflowRunEventType::UserSteer,
                attempt: node.attempt,
                rework_count: node.rework_count,
                payload,
                created_at: delivered_at,
            })
            .map_err(persistence_err)?;

        emit_workflow_progress_event(self.runtime.app_handle(), Some(self.runtime), &event);
        if crate::features::issue::progress_sync::sync_workflow_progress_in_connection(
            &db.connection,
            detail.run.id,
            std::slice::from_ref(&event),
        )
        .ok()
        .flatten()
        .is_some()
        {
            emit_workflow_issue_timeline_changed(
                self.runtime.app_handle(),
                detail.run.issue_id,
                None,
            );
            self.runtime.notify_outbox_worker();
        }
        if has_issue {
            emit_workflow_project_list_changed(
                self.runtime.app_handle(),
                detail.run.project_id,
                "issue_activity",
            );
        }

        Ok(SteerWorkflowRunNodeResponse {
            event,
            delivery_mode,
        })
    }
}
