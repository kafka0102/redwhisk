import { invokeCommand } from "./command-client";

export type TuiHookAgentKind = "codex" | "grok" | "antigravity";

export interface TuiHookRegistrationStatus {
  codexRegistered: boolean;
  grokRegistered: boolean;
  antigravityRegistered: boolean;
  codexHooksOutdated: boolean;
  grokHooksOutdated: boolean;
  antigravityHooksOutdated: boolean;
  codexHooksFeatureEnabled: boolean;
  channelAvailable: boolean;
  registrationAllowed: boolean;
}

export interface TuiHookAgentInput {
  agent: TuiHookAgentKind;
}

export function detectTuiHookRegistration(): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>(
    "detect_tui_hook_registration",
  );
}

export function installTuiHook(
  input: TuiHookAgentInput,
): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("install_tui_hook", {
    input,
  });
}

export function uninstallTuiHook(
  input: TuiHookAgentInput,
): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("uninstall_tui_hook", {
    input,
  });
}

export function enableCodexHooksFeature(): Promise<TuiHookRegistrationStatus> {
  return invokeCommand<TuiHookRegistrationStatus>("enable_codex_hooks_feature");
}
