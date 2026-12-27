import { invokeCommand } from "../../shared/commands/command-client";
import type { OriginalSessionUnavailableReason } from "./agent-session-commands";

export interface GetOriginalSessionAvailabilityInput {
  projectId: number;
  sessionId: number;
}

export interface OriginalSessionAvailabilityResponse {
  sessionId: number;
  unavailableReason: OriginalSessionUnavailableReason | null;
}

export function getOriginalSessionAvailability(
  input: GetOriginalSessionAvailabilityInput,
): Promise<OriginalSessionAvailabilityResponse> {
  return invokeCommand<OriginalSessionAvailabilityResponse>(
    "get_original_session_availability",
    { input },
  );
}
