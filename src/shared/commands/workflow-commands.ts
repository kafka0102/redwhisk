import { invokeCommand } from "./command-client";
import type { AgentType } from "../agents/agent-type";
import type { SkillSourceKind } from "../agent-skills/managed-skill-commands";
import type { AgentTeamRecord, TeamMemberRecord } from "./agent-team-commands";

export type WorkflowNodeType =
  | "interactive"
  | "agent"
  | "script"
  | "approval"
  | "sub_workflow"
  | "child_issues";

export type WorkflowReportMode = "card" | "comment" | "none";

export type WorkflowGateEvidenceMode = "auto" | "required" | "disabled";

export interface WorkflowNodeConfig {
  id: string;
  name: string;
  nodeType: WorkflowNodeType;
  enabled: boolean;
  optional: boolean;
  rejectToNodeId: string | null;
  maxReworks: number;
  reportMode: WorkflowReportMode;
  instruction: string;
  teamMemberId: number | null;
  modelOverride: string | null;
  requireConfirmAfter: boolean;
  command: string;
  timeoutSec: number;
  approvalChecklist: string;
  subWorkflowId: number | null;
  gateEvidenceMode?: WorkflowGateEvidenceMode;
  preSubmitCheckCommand?: string | null;
}

export interface WorkflowRunStatsSummary {
  runTotal: number;
  runActive: number;
  successRate: number | null;
  avgScore: number | null;
}

export interface WorkflowDefinitionRecord {
  id: number;
  name: string;
  defaultTeamId: number;
  templateKey: string | null;
  isDefault: boolean;
  nodes: WorkflowNodeConfig[];
  boundProjectNames: string[];
  runStats?: WorkflowRunStatsSummary | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowTemplateDescriptor {
  key: string;
  name: string;
  description: string;
  nodes: WorkflowNodeConfig[];
}

export interface WorkflowTemplateListResponse {
  templates: WorkflowTemplateDescriptor[];
}

export interface WorkflowTemplateSkillMeta {
  name: string;
  summary: string;
  gitUrl: string;
}

export interface WorkflowTemplateSuiteNode {
  id: string;
  name: string;
  nodeType: WorkflowNodeType;
  optional: boolean;
  rejectToNodeId: string | null;
  maxReworks: number;
  reportMode: WorkflowReportMode;
  instruction: string;
  command: string;
  timeoutSec: number;
  recommendedAgentType: AgentType | null;
  requiredSkillName: string | null;
}

export interface WorkflowTemplateSuiteWorkflow {
  key: string;
  name: string;
  defaultWorkflowName: string;
  description: string;
  nodes: WorkflowTemplateSuiteNode[];
}

export interface WorkflowTemplateSuiteDescriptor {
  key: string;
  name: string;
  tag: string;
  description: string;
  defaultTeamName: string;
  repoBaseUrl: string;
  skills: WorkflowTemplateSkillMeta[];
  workflows: WorkflowTemplateSuiteWorkflow[];
}

export interface WorkflowTemplateSuiteListResponse {
  suites: WorkflowTemplateSuiteDescriptor[];
}

export interface WizardNodeAssignmentInput {
  nodeId: string;
  agentProfileId?: number | null;
  requiredSkillIds?: number[];
  instruction?: string | null;
  command?: string | null;
}

export interface CreateWorkflowFromWizardInput {
  suiteKey: string;
  workflowTypeKey: string;
  workflowName: string;
  teamName: string;
  nodes: WizardNodeAssignmentInput[];
}

export interface CreateWorkflowFromWizardResult {
  workflow: WorkflowDefinitionRecord;
  team: AgentTeamRecord;
}

export interface WorkflowDefinitionListResponse {
  workflows: WorkflowDefinitionRecord[];
}

export interface GetWorkflowDefinitionInput {
  id: number;
}

export interface CreateWorkflowFromTemplateInput {
  templateKey: string;
  name?: string | null;
  defaultTeamId?: number | null;
}

export interface SaveWorkflowDefinitionInput {
  id?: number | null;
  name: string;
  defaultTeamId: number;
  templateKey?: string | null;
  nodes?: WorkflowNodeConfig[];
}

export interface DuplicateWorkflowDefinitionInput {
  id: number;
}

export interface SetDefaultWorkflowDefinitionInput {
  id: number;
}

export interface GetWorkflowDeleteImpactInput {
  id: number;
}

export interface WorkflowDeleteImpact {
  workflowId: number;
  isLastWorkflow: boolean;
  isDefault: boolean;
  boundProjectNames: string[];
  boundLabelNames: string[];
}

export interface DeleteWorkflowDefinitionInput {
  id: number;
}

export interface GetWorkflowExecutionSnapshotInput {
  workflowId?: number | null;
}

export interface WorkflowSnapshotAgentProfile {
  id: number;
  name: string;
  agentType: AgentType;
  command: string;
  mode: string;
  dangerous: boolean;
  enabled: boolean;
}

export interface WorkflowSnapshotSkill {
  id: number;
  name: string;
  sourceKind: SkillSourceKind;
  summary: string;
  managedPath: string | null;
}

export interface WorkflowSnapshotMember {
  member: TeamMemberRecord;
  agentProfile: WorkflowSnapshotAgentProfile | null;
  requiredSkills: WorkflowSnapshotSkill[];
  availableSkills: WorkflowSnapshotSkill[];
}

export interface WorkflowExecutionSnapshot {
  workflow: WorkflowDefinitionRecord;
  team: AgentTeamRecord;
  members: WorkflowSnapshotMember[];
}

export function listWorkflowTemplates(): Promise<WorkflowTemplateListResponse> {
  return invokeCommand<WorkflowTemplateListResponse>("list_workflow_templates");
}

export function listWorkflowTemplateSuites(): Promise<WorkflowTemplateSuiteListResponse> {
  return invokeCommand<WorkflowTemplateSuiteListResponse>(
    "list_workflow_template_suites",
  );
}

export function createWorkflowFromWizard(
  input: CreateWorkflowFromWizardInput,
): Promise<CreateWorkflowFromWizardResult> {
  return invokeCommand<CreateWorkflowFromWizardResult>(
    "create_workflow_from_wizard",
    { input },
  );
}

export function listWorkflowDefinitions(): Promise<WorkflowDefinitionListResponse> {
  return invokeCommand<WorkflowDefinitionListResponse>(
    "list_workflow_definitions",
  );
}

export function getWorkflowDefinition(
  input: GetWorkflowDefinitionInput,
): Promise<WorkflowDefinitionRecord> {
  return invokeCommand<WorkflowDefinitionRecord>("get_workflow_definition", {
    input,
  });
}

export function createWorkflowFromTemplate(
  input: CreateWorkflowFromTemplateInput,
): Promise<WorkflowDefinitionRecord> {
  return invokeCommand<WorkflowDefinitionRecord>(
    "create_workflow_from_template",
    { input },
  );
}

export function saveWorkflowDefinition(
  input: SaveWorkflowDefinitionInput,
): Promise<WorkflowDefinitionRecord> {
  return invokeCommand<WorkflowDefinitionRecord>("save_workflow_definition", {
    input,
  });
}

export function duplicateWorkflowDefinition(
  input: DuplicateWorkflowDefinitionInput,
): Promise<WorkflowDefinitionRecord> {
  return invokeCommand<WorkflowDefinitionRecord>(
    "duplicate_workflow_definition",
    { input },
  );
}

export function setDefaultWorkflowDefinition(
  input: SetDefaultWorkflowDefinitionInput,
): Promise<WorkflowDefinitionRecord> {
  return invokeCommand<WorkflowDefinitionRecord>(
    "set_default_workflow_definition",
    { input },
  );
}

export function getWorkflowDeleteImpact(
  input: GetWorkflowDeleteImpactInput,
): Promise<WorkflowDeleteImpact> {
  return invokeCommand<WorkflowDeleteImpact>("get_workflow_delete_impact", {
    input,
  });
}

export function deleteWorkflowDefinition(
  input: DeleteWorkflowDefinitionInput,
): Promise<void> {
  return invokeCommand<void>("delete_workflow_definition", { input });
}

export function getWorkflowExecutionSnapshot(
  input: GetWorkflowExecutionSnapshotInput = {},
): Promise<WorkflowExecutionSnapshot> {
  return invokeCommand<WorkflowExecutionSnapshot>(
    "get_workflow_execution_snapshot",
    { input },
  );
}
