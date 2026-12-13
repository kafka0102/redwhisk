import { Layers, Workflow } from "lucide-react";
import { useState, type JSX } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

import {
  getAgentAbbr,
  getAgentLogoSrc,
} from "../../../shared/agents/agent-visuals";
import type { IssueTimelineActor } from "../issue-commands";

type TimelineAvatarKind = "system" | "agent" | "user";

const SYSTEM_ACTOR_NAMES = new Set([
  "RedWhisk",
  "工作流引擎",
  "Workflow Engine",
]);

function resolveTimelineAvatarKind(
  actor: Pick<IssueTimelineActor, "actorKind" | "name">,
): TimelineAvatarKind {
  if (
    actor.actorKind === "system" ||
    SYSTEM_ACTOR_NAMES.has(actor.name.trim())
  ) {
    return "system";
  }
  if (actor.actorKind === "agent") {
    return "agent";
  }
  return "user";
}

export function IssueTimelineAvatar({
  actor,
}: {
  actor: IssueTimelineActor;
}): JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const kind = resolveTimelineAvatarKind(actor);

  if (kind === "system") {
    const isWorkflowEngine =
      actor.name.trim() === "工作流引擎" ||
      actor.name.trim() === "Workflow Engine";
    return (
      <div
        aria-hidden="true"
        className="issue-timeline__avatar-box issue-timeline__avatar-box--system"
        data-avatar-kind="system"
        title={actor.name}
      >
        {isWorkflowEngine ? (
          <Workflow size={13} strokeWidth={2} />
        ) : (
          <Layers size={13} strokeWidth={2} />
        )}
      </div>
    );
  }

  if (kind === "agent") {
    const agentType = actor.agentType ?? "codex";
    const logoSrc = getAgentLogoSrc(agentType);
    const showLogo = Boolean(logoSrc) && failedSrc !== logoSrc;
    const abbr = getAgentAbbr(agentType, actor.name);

    return (
      <div
        aria-hidden="true"
        className="issue-timeline__avatar-box issue-timeline__avatar-box--agent"
        data-avatar-kind="agent"
        title={actor.name}
      >
        {showLogo ? (
          <img
            alt=""
            className="issue-timeline__avatar issue-timeline__avatar--agent"
            src={logoSrc}
            onError={() => setFailedSrc(logoSrc)}
          />
        ) : (
          <span className="issue-timeline__avatar-abbr">{abbr}</span>
        )}
      </div>
    );
  }

  const candidate = resolveUserAvatarSrc(actor);
  const showImage = candidate !== null && failedSrc !== candidate;

  return (
    <div
      aria-hidden="true"
      className="issue-timeline__avatar-box issue-timeline__avatar-box--user"
      data-avatar-kind="user"
      title={actor.name}
    >
      {showImage ? (
        <img
          alt=""
          className="issue-timeline__avatar"
          src={candidate}
          onError={() => setFailedSrc(candidate)}
        />
      ) : (
        <span className="issue-timeline__avatar-initial">
          {deriveUserInitial(actor.name)}
        </span>
      )}
    </div>
  );
}

function resolveUserAvatarSrc(actor: IssueTimelineActor): string | null {
  if (actor.actorKind === "remote") {
    const url = actor.avatarUrl?.trim();
    return url ? url : null;
  }
  const path = actor.avatarPath?.trim();
  return path ? convertFileSrc(path) : null;
}

function deriveUserInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "U";
  }
  return Array.from(trimmed)[0].toUpperCase();
}
