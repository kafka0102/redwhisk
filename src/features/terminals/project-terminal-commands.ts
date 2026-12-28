import { invokeCommand } from "../../shared/commands/command-client";

export interface ProjectTerminalSummary {
  configId: number;
  sessionId: number;
  name: string;
  workingDir: string;
  launchCommand: string;
}

export interface CreateProjectTerminalInput {
  projectId: number;
}

export type CreateProjectTerminalResult = ProjectTerminalSummary;

export interface CreateTemporaryProjectTerminalInput {
  projectId: number;
  agentSessionId: number;
}

export interface CreateTemporaryProjectTerminalResult {
  sessionId: number;
  name: string;
  workingDir: string;
  launchCommand: string;
}

export interface ListProjectTerminalsInput {
  projectId: number;
}

export interface ListProjectTerminalsResult {
  terminals: ProjectTerminalSummary[];
  activeTemporarySessionIds?: number[];
}

export interface EnsureProjectTerminalsInput {
  projectId: number;
}

export interface EnsureProjectTerminalFailure {
  configId: number;
  name: string;
  message: string;
  reason?: string;
}

export interface EnsureProjectTerminalsResult {
  terminals: ProjectTerminalSummary[];
  shellFailures: EnsureProjectTerminalFailure[];
}

export interface ReadProjectTerminalInput {
  projectId: number;
  sessionId: number;
  maxBytes?: number;
}

export interface ReadProjectTerminalResult {
  sessionId: number;
  snapshot: string;
  isActive: boolean;
  isTruncated?: boolean;
}

export interface RestoreProjectTerminalInput {
  projectId: number;
  sessionId: number;
  sinceSequence?: number;
}

export interface RestoreProjectTerminalResult {
  sessionId: number;
  sequence: number;
  chunks: number[][];
  isComplete: boolean;
  isActive: boolean;
  deltaBase64?: string;
}

export interface WriteProjectTerminalInput {
  projectId: number;
  sessionId: number;
  data: string;
}

export interface ResizeProjectTerminalInput {
  projectId: number;
  sessionId: number;
  rows: number;
  cols: number;
}

export interface CloseProjectTerminalInput {
  projectId: number;
  sessionId: number;
}

export interface UpdateProjectTerminalConfigInput {
  projectId: number;
  configId: number;
  name: string;
  workingDir: string;
  launchCommand: string;
}

export interface UpdateProjectTerminalConfigResult {
  terminal: ProjectTerminalSummary;
}

export interface DeleteProjectTerminalConfigInput {
  projectId: number;
  configId: number;
}

export interface DeleteProjectTerminalConfigResult {
  configId: number;
  sessionId: number | null;
}

export interface ResetProjectTerminalsInput {
  projectId: number;
}

export interface ResetProjectTerminalsResult {
  terminals: ProjectTerminalSummary[];
  shellFailures: EnsureProjectTerminalFailure[];
}

export interface ClearProjectTerminalsInput {
  projectId: number;
}

export interface ClearProjectTerminalsResult {
  deletedConfigIds: number[];
}

export interface CloseProjectTerminalsInput {
  projectId: number;
}

export interface CloseProjectTerminalsResult {
  closedConfigIds: number[];
}

export interface StartProjectTerminalInput {
  projectId: number;
  configId: number;
}

export interface StartProjectTerminalResult {
  terminal: ProjectTerminalSummary;
}

export function createProjectTerminal(
  input: CreateProjectTerminalInput,
): Promise<CreateProjectTerminalResult> {
  return invokeCommand<CreateProjectTerminalResult>("create_project_terminal", {
    input,
  });
}

export function createTemporaryProjectTerminal(
  input: CreateTemporaryProjectTerminalInput,
): Promise<CreateTemporaryProjectTerminalResult> {
  return invokeCommand<CreateTemporaryProjectTerminalResult>(
    "create_temporary_project_terminal",
    { input },
  );
}

export function readProjectTerminal(
  input: ReadProjectTerminalInput,
): Promise<ReadProjectTerminalResult> {
  return invokeCommand<ReadProjectTerminalResult>("read_project_terminal", {
    input,
  });
}

export function listProjectTerminals(
  input: ListProjectTerminalsInput,
): Promise<ListProjectTerminalsResult> {
  return invokeCommand<ListProjectTerminalsResult>("list_project_terminals", {
    input,
  });
}

export function ensureProjectTerminals(
  input: EnsureProjectTerminalsInput,
): Promise<EnsureProjectTerminalsResult> {
  return invokeCommand<EnsureProjectTerminalsResult>(
    "ensure_project_terminals",
    {
      input,
    },
  );
}

export function restoreProjectTerminal(
  input: RestoreProjectTerminalInput,
): Promise<RestoreProjectTerminalResult> {
  return invokeCommand<RestoreProjectTerminalResult>(
    "restore_project_terminal",
    {
      input,
    },
  );
}

export interface SubscribeProjectTerminalOutputInput {
  projectId: number;
  sessionId: number;
}

export function subscribeProjectTerminalOutput(
  input: SubscribeProjectTerminalOutputInput,
): Promise<void> {
  return invokeCommand("subscribe_project_terminal_output", { input });
}

export function unsubscribeProjectTerminalOutput(
  input: SubscribeProjectTerminalOutputInput,
): Promise<void> {
  return invokeCommand("unsubscribe_project_terminal_output", { input });
}

export function writeProjectTerminal(
  input: WriteProjectTerminalInput,
): Promise<void> {
  return invokeCommand("write_project_terminal", { input });
}

export function resizeProjectTerminal(
  input: ResizeProjectTerminalInput,
): Promise<void> {
  return invokeCommand("resize_project_terminal", { input });
}

export function closeProjectTerminal(
  input: CloseProjectTerminalInput,
): Promise<void> {
  return invokeCommand("close_project_terminal", { input });
}

export function updateProjectTerminalConfig(
  input: UpdateProjectTerminalConfigInput,
): Promise<UpdateProjectTerminalConfigResult> {
  return invokeCommand<UpdateProjectTerminalConfigResult>(
    "update_project_terminal_config",
    { input },
  );
}

export function deleteProjectTerminalConfig(
  input: DeleteProjectTerminalConfigInput,
): Promise<DeleteProjectTerminalConfigResult> {
  return invokeCommand<DeleteProjectTerminalConfigResult>(
    "delete_project_terminal_config",
    { input },
  );
}

export function resetProjectTerminals(
  input: ResetProjectTerminalsInput,
): Promise<ResetProjectTerminalsResult> {
  return invokeCommand<ResetProjectTerminalsResult>("reset_project_terminals", {
    input,
  });
}

export function clearProjectTerminals(
  input: ClearProjectTerminalsInput,
): Promise<ClearProjectTerminalsResult> {
  return invokeCommand<ClearProjectTerminalsResult>("clear_project_terminals", {
    input,
  });
}

export function closeProjectTerminals(
  input: CloseProjectTerminalsInput,
): Promise<CloseProjectTerminalsResult> {
  return invokeCommand<CloseProjectTerminalsResult>("close_project_terminals", {
    input,
  });
}

export function startProjectTerminal(
  input: StartProjectTerminalInput,
): Promise<StartProjectTerminalResult> {
  return invokeCommand<StartProjectTerminalResult>("start_project_terminal", {
    input,
  });
}

export interface ProjectTerminalShortcutCommandRecord {
  id: number;
  projectId: number;
  command: string;
  sortOrder: number;
}

export interface ListProjectTerminalShortcutCommandsInput {
  projectId: number;
}

export interface ListProjectTerminalShortcutCommandsResult {
  commands: ProjectTerminalShortcutCommandRecord[];
}

export interface SaveProjectTerminalShortcutCommandInput {
  id?: number;
  projectId: number;
  command: string;
  sortOrder: number;
}

export interface DeleteProjectTerminalShortcutCommandInput {
  id: number;
}

export interface ReadProjectTerminalCwdInput {
  projectId: number;
  sessionId: number;
}

export interface ReadProjectTerminalCwdResult {
  sessionId: number;
  cwd: string | null;
}

export function listProjectTerminalShortcutCommands(
  input: ListProjectTerminalShortcutCommandsInput,
): Promise<ListProjectTerminalShortcutCommandsResult> {
  return invokeCommand<ListProjectTerminalShortcutCommandsResult>(
    "list_project_terminal_shortcut_commands",
    { input },
  );
}

export function saveProjectTerminalShortcutCommand(
  input: SaveProjectTerminalShortcutCommandInput,
): Promise<ProjectTerminalShortcutCommandRecord> {
  return invokeCommand<ProjectTerminalShortcutCommandRecord>(
    "save_project_terminal_shortcut_command",
    { input },
  );
}

export function deleteProjectTerminalShortcutCommand(
  input: DeleteProjectTerminalShortcutCommandInput,
): Promise<void> {
  return invokeCommand("delete_project_terminal_shortcut_command", { input });
}

export function readProjectTerminalCwd(
  input: ReadProjectTerminalCwdInput,
): Promise<ReadProjectTerminalCwdResult> {
  return invokeCommand<ReadProjectTerminalCwdResult>(
    "read_project_terminal_cwd",
    { input },
  );
}
