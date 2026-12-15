import type { IssueBoardRecord } from "../features/issues/issue-mirror-commands";

/**
 * 共享 Issue 看板记录 fixture 工厂。
 *
 * `toBoardRecord` 在入参缺少 `source` 时会写入空字符串 `""`，导致
 * `isDirectEditableBacklog` 判定为 `false`、点击待办卡片静默进入只读详情页而非编辑页。
 * 这里默认提供 `source: "local"`，确保测试夹具与真实待办行为一致。
 */
export function makeIssueBoardRecord(
  overrides: Partial<IssueBoardRecord> = {},
): IssueBoardRecord {
  return {
    id: 101,
    number: 42,
    projectId: 1,
    title: "测试 Issue",
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    source: "local",
    provider: null,
    externalNumber: null,
    remoteState: null,
    remoteLabels: [],
    syncStatus: null,
    remoteClosedWhileRunning: false,
    remoteReopened: false,
    pullRequestUrl: null,
    remoteAssignee: null,
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    statusChangedAt: 1_700_000_000_000,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
}
