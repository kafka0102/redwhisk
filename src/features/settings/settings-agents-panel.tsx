import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { GripVertical, Info } from "lucide-react";

import { Button, Empty, EmptyTitle } from "@/components/ui";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { type AgentProfileRecord, type AgentScope } from "./settings-commands";
import { AgentProfileForm } from "./agent-profile-form";
import { TuiHookRegistrationCard } from "./tui-hook-registration-card";
import { useAgentCommandArgs } from "./use-agent-command-args";
import { formatAgentTypeLabel, getAgentLogoSrc } from "../agents/agent-visuals";
import { useI18n } from "../../shared/i18n/i18n";
import {
  agentRowIdAtPoint,
  agentRowOrderChanged,
  moveAgentRow,
  type AgentRowReorderDrag,
} from "./agent-row-reorder";
import { filterVisibleAgentProfiles } from "./agent-profile-visibility";
import { mergeVisibleAgentOrderIntoAllProfiles } from "./agent-profile-order";

interface AddFormState<TProjectId extends number | null = number | null> {
  projectId: TProjectId;
}

interface EditingProfileState<
  TProjectId extends number | null = number | null,
> {
  contextProjectId: TProjectId;
  profile: AgentProfileRecord;
}

interface AgentsSettingsPanelProps<
  TProjectId extends number | null = number | null,
> {
  addForm: AddFormState<TProjectId> | null;
  deletingProfileId: number | null;
  editingProfile: EditingProfileState<TProjectId> | null;
  errorMessage: string | null;
  loadState: "loading" | "ready" | "error";
  profiles: AgentProfileRecord[];
  projectId: TProjectId;
  scopeProfileCounts: Record<AgentScope, number>;
  onAddFormChange: (form: AddFormState<TProjectId> | null) => void;
  onDeleteProfile: (profile: AgentProfileRecord) => void;
  onEditingProfileChange: (
    state: EditingProfileState<TProjectId> | null,
  ) => void;
  onProfileSaved: (profile: AgentProfileRecord) => void;
  onReorderProfiles: (orderedIds: number[]) => void;
}

export function AgentsSettingsPanel<
  TProjectId extends number | null = number | null,
>({
  addForm,
  deletingProfileId,
  editingProfile,
  errorMessage,
  loadState,
  profiles,
  projectId,
  scopeProfileCounts,
  onAddFormChange,
  onDeleteProfile,
  onEditingProfileChange,
  onProfileSaved,
  onReorderProfiles,
}: AgentsSettingsPanelProps<TProjectId>) {
  const { messages, t } = useI18n();
  // Tauri 默认开启文件拖放，macOS WKWebView 不再把 dragover 交给页面。
  // 排序改走指针事件：移动时整行换位，松手再保存。
  const reorderDragRef = useRef<AgentRowReorderDrag | null>(null);
  const [previewIds, setPreviewIds] = useState<number[] | null>(null);
  const profilesRef = useRef(profiles);
  const onReorderProfilesRef = useRef(onReorderProfiles);
  useEffect(() => {
    profilesRef.current = profiles;
    onReorderProfilesRef.current = onReorderProfiles;
  });
  const visibleProfiles = useMemo(
    () => filterVisibleAgentProfiles(profiles),
    [profiles],
  );
  const orderedProfiles = useMemo(
    () => applyPreviewOrder(visibleProfiles, previewIds),
    [previewIds, visibleProfiles],
  );
  // ADR-0020 决策 8：批量获取可见 profiles 的启动参数；codex/claude 返回非空、
  // opencode/grok 当前为空。仅非空时命令列渲染「i」图标。
  const { argsByProfileId } = useAgentCommandArgs(visibleProfiles);

  return (
    <>
      {errorMessage ? (
        <p
          className="text-xs text-destructive"
          role="status"
          aria-label={messages.settings.status}
        >
          {errorMessage}
        </p>
      ) : null}

      {loadState === "loading" ? (
        <p className="grid min-h-24 place-items-center px-6 pt-2 text-xs text-muted-foreground">
          {messages.settings.loading}
        </p>
      ) : visibleProfiles.length === 0 ? (
        <Empty className="min-h-32 border border-border">
          <EmptyTitle>{messages.settings.noAgents}</EmptyTitle>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-border bg-card">
          <Table
            aria-label={messages.settings.configuredAgents}
            className="min-w-[960px] [&_td]:text-sm [&_th]:text-sm"
          >
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-12">
                  {t("settings.agentOrder")}
                </TableHead>
                <TableHead className="w-14">{messages.settings.type}</TableHead>
                <TableHead className="w-[300px]">
                  {messages.settings.name}
                </TableHead>
                <TableHead className="w-[22%]">
                  {messages.settings.command}
                </TableHead>
                <TableHead className="w-24">
                  {messages.settings.displayMode}
                </TableHead>
                <TableHead className="w-20">
                  {messages.settings.enabled}
                </TableHead>
                <TableHead className="w-24">
                  {messages.settings.scope}
                </TableHead>
                <TableHead className="w-40">
                  {messages.settings.actions}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orderedProfiles.map((profile) => {
                const agentLabel = formatAgentTypeLabel(profile.agentType);
                const handleEdit = () => {
                  onEditingProfileChange({
                    contextProjectId: projectId,
                    profile,
                  });
                  onAddFormChange(null);
                };
                const commandArgs = argsByProfileId.get(profile.id) ?? [];
                const hasCommandArgs = commandArgs.length > 0;
                const displayModeLabel =
                  profile.displayMode === "tui"
                    ? messages.settings.displayModeTui
                    : messages.settings.displayModeJson;
                const enabledLabel = profile.enabled
                  ? messages.settings.enabledYes
                  : messages.settings.enabledNo;

                const handleReorderPointerDown = (
                  event: ReactPointerEvent<HTMLButtonElement>,
                ) => {
                  if (event.button !== 0) {
                    return;
                  }
                  event.preventDefault();
                  const handle = event.currentTarget;
                  if (typeof handle.setPointerCapture === "function") {
                    handle.setPointerCapture(event.pointerId);
                  }
                  const startOrderedIds = filterVisibleAgentProfiles(
                    profilesRef.current,
                  ).map((item) => item.id);
                  reorderDragRef.current = {
                    pointerId: event.pointerId,
                    draggedId: profile.id,
                    startOrderedIds,
                    lastOrderedIds: startOrderedIds,
                  };
                };

                const handleReorderPointerMove = (
                  event: ReactPointerEvent<HTMLButtonElement>,
                ) => {
                  const drag = reorderDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) {
                    return;
                  }
                  const targetId = agentRowIdAtPoint(
                    event.clientX,
                    event.clientY,
                  );
                  if (targetId === null) {
                    return;
                  }
                  const nextIds = moveAgentRow(
                    drag.lastOrderedIds,
                    drag.draggedId,
                    targetId,
                  );
                  if (!agentRowOrderChanged(drag.lastOrderedIds, nextIds)) {
                    return;
                  }
                  drag.lastOrderedIds = nextIds;
                  setPreviewIds(nextIds);
                };

                const handleReorderPointerEnd = (
                  event: ReactPointerEvent<HTMLButtonElement>,
                ) => {
                  const drag = reorderDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) {
                    return;
                  }
                  reorderDragRef.current = null;
                  const handle = event.currentTarget;
                  if (
                    typeof handle.hasPointerCapture === "function" &&
                    handle.hasPointerCapture(event.pointerId)
                  ) {
                    handle.releasePointerCapture(event.pointerId);
                  }
                  setPreviewIds(null);
                  if (
                    agentRowOrderChanged(
                      drag.startOrderedIds,
                      drag.lastOrderedIds,
                    )
                  ) {
                    onReorderProfilesRef.current(
                      mergeVisibleAgentOrderIntoAllProfiles(
                        profilesRef.current,
                        drag.lastOrderedIds,
                      ),
                    );
                  }
                };

                return (
                  <TableRow
                    key={profile.id}
                    data-agent-profile-id={profile.id}
                    className={profile.enabled ? undefined : "bg-muted/50"}
                  >
                    <TableCell>
                      <button
                        type="button"
                        aria-label={t("settings.reorderAgent", {
                          profileName: profile.name,
                        })}
                        title={t("settings.agentOrder")}
                        className="grid size-7 cursor-grab touch-none place-items-center rounded-sm text-muted-foreground active:cursor-grabbing"
                        onPointerDown={handleReorderPointerDown}
                        onPointerMove={handleReorderPointerMove}
                        onPointerUp={handleReorderPointerEnd}
                        onPointerCancel={handleReorderPointerEnd}
                      >
                        <GripVertical aria-hidden="true" className="size-4" />
                      </button>
                    </TableCell>
                    <TableCell>
                      <img
                        alt={t("agentsFeature.agentTypeAlt", {
                          label: agentLabel,
                        })}
                        className="block size-[22px]"
                        src={getAgentLogoSrc(profile.agentType)}
                      />
                    </TableCell>
                    <TableCell className="max-w-[300px]">
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={profile.name}
                        className="h-auto max-w-full justify-start px-0 font-semibold hover:bg-transparent"
                        onClick={handleEdit}
                      >
                        <span className="min-w-0 truncate">{profile.name}</span>
                      </Button>
                    </TableCell>
                    <TableCell className="overflow-hidden font-mono text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <span className="min-w-0 truncate">
                          {formatCommandName(profile.command)}
                        </span>
                        {hasCommandArgs ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label={
                                    messages.settings.commandArgsTooltip
                                  }
                                  className="text-muted-foreground hover:text-foreground"
                                >
                                  <Info
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0"
                                  />
                                </button>
                              }
                            />
                            <TooltipContent
                              side="top"
                              aria-label={messages.settings.commandArgsTooltip}
                            >
                              <span className="font-mono whitespace-pre-wrap break-all">
                                {commandArgs.join(" ")}
                              </span>
                            </TooltipContent>
                          </Tooltip>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>{displayModeLabel}</TableCell>
                    <TableCell>{enabledLabel}</TableCell>
                    <TableCell>
                      {profile.scope === "global"
                        ? messages.settings.globalScope
                        : messages.settings.projectScope}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Button
                          type="button"
                          variant="link"
                          aria-label={`${messages.settings.edit} ${profile.name}`}
                          className="h-auto p-0 font-semibold hover:no-underline"
                          onClick={handleEdit}
                        >
                          {messages.settings.edit}
                        </Button>
                        <Button
                          type="button"
                          variant="link"
                          aria-label={`${messages.settings.delete} ${profile.name}`}
                          disabled={deletingProfileId === profile.id}
                          className="h-auto p-0 font-semibold text-destructive hover:no-underline"
                          onClick={() => {
                            onDeleteProfile(profile);
                          }}
                        >
                          {messages.settings.delete}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {addForm ? (
        <AgentProfileForm
          key={`create-${addForm.projectId}`}
          mode="create"
          scope="global"
          projectId={addForm.projectId}
          scopeProfileCounts={scopeProfileCounts}
          onCancel={() => onAddFormChange(null)}
          onSaved={onProfileSaved}
        />
      ) : null}

      {editingProfile ? (
        <AgentProfileForm
          key={`edit-${editingProfile.profile.id}`}
          mode="edit"
          scope={editingProfile.profile.scope}
          projectId={projectId}
          profile={editingProfile.profile}
          scopeProfileCounts={scopeProfileCounts}
          onCancel={() => onEditingProfileChange(null)}
          onSaved={onProfileSaved}
        />
      ) : null}

      <TuiHookRegistrationCard />
    </>
  );
}

function applyPreviewOrder(
  profiles: AgentProfileRecord[],
  previewIds: readonly number[] | null,
): AgentProfileRecord[] {
  if (!previewIds) {
    return profiles;
  }
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const previewed = previewIds.flatMap((id) => {
    const profile = byId.get(id);
    return profile ? [profile] : [];
  });
  const previewedIds = new Set(previewed.map((profile) => profile.id));
  return [
    ...previewed,
    ...profiles.filter((profile) => !previewedIds.has(profile.id)),
  ];
}

function formatCommandName(command: string): string {
  const trimmedCommand = command.trim();
  if (trimmedCommand.length === 0) return "—";

  const normalizedCommand = trimmedCommand.replace(/\\/g, "/");
  const commandParts = normalizedCommand.split("/").filter(Boolean);
  return commandParts[commandParts.length - 1] ?? trimmedCommand;
}
