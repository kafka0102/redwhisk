import { describe, expect, it } from "vitest";

import i18n from "../../shared/i18n/i18n-instance";
import {
  buildChangesConflictPrompt,
  getChangesConflictDialogCopy,
  isMergeConflictError,
  isPullConflictError,
  isPushDivergedError,
} from "./changes-conflict-resolution";

const zhT = i18n.getFixedT("zh");
const enT = i18n.getFixedT("en");

describe("changes-conflict-resolution", () => {
  it("detects pull conflict, push diverged, and merge conflict command errors and rejects non-matching subconditions", () => {
    expect(
      isPullConflictError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      }),
    ).toBe(true);
    expect(
      isPushDivergedError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "diverged",
        reason: "pushRequiresManualSync",
      }),
    ).toBe(true);
    expect(
      isMergeConflictError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "merge conflict",
        reason: "mergeAbortedDueToConflict",
      }),
    ).toBe(true);

    // 反例 1：非 CommandError（Error 实例 / null / 缺少 code / 非法 code）
    for (const detector of [
      isPullConflictError,
      isPushDivergedError,
      isMergeConflictError,
    ]) {
      expect(detector(new Error("boom"))).toBe(false);
      expect(detector(null)).toBe(false);
      expect(
        detector({
          code: "invalid_code",
          message: "conflict",
          reason: "pullAbortedDueToConflict",
        }),
      ).toBe(false);
    }

    // 反例 2：reason 命中但 error.code 不匹配
    expect(
      isPullConflictError({
        code: "WORKSPACE_DIFF_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      }),
    ).toBe(false);
    expect(
      isPushDivergedError({
        code: "WORKSPACE_DIFF_FAILED",
        message: "diverged",
        reason: "pushRequiresManualSync",
      }),
    ).toBe(false);
    expect(
      isMergeConflictError({
        code: "WORKSPACE_DIFF_FAILED",
        message: "merge conflict",
        reason: "mergeAbortedDueToConflict",
      }),
    ).toBe(false);

    // 反例 3：error.code 命中但 reason 不匹配（普通错误或其它冲突 reason）
    expect(
      isPullConflictError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "git failed",
        reason: "gitCommandFailed",
      }),
    ).toBe(false);
    expect(
      isPullConflictError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "diverged",
        reason: "pushRequiresManualSync",
      }),
    ).toBe(false);
    expect(
      isPushDivergedError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      }),
    ).toBe(false);
    expect(
      isMergeConflictError({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      }),
    ).toBe(false);
  });

  it("builds bilingual dialog copy across all conflict variants", () => {
    const pullAndPushZh = getChangesConflictDialogCopy(
      {
        kind: "pull_conflict",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: true,
      },
      zhT,
    );
    expect(pullAndPushZh.title).toBe("代码存在冲突");
    expect(pullAndPushZh.confirmLabel).toBe("确认");
    expect(pullAndPushZh.cancelLabel).toBe("取消");
    expect(pullAndPushZh.message).toContain("解决冲突并推送");

    const pullOnlyEn = getChangesConflictDialogCopy(
      {
        kind: "pull_conflict",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: false,
      },
      enT,
    );
    expect(pullOnlyEn.title).toBe("Merge Conflict Detected");
    expect(pullOnlyEn.confirmLabel).toBe("Confirm");
    expect(pullOnlyEn.cancelLabel).toBe("Cancel");
    expect(pullOnlyEn.message).toContain("pull and resolve conflicts?");
    expect(pullOnlyEn.message).not.toContain("and push");

    const divergedZh = getChangesConflictDialogCopy(
      {
        kind: "push_diverged",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: true,
      },
      zhT,
    );
    expect(divergedZh.title).toBe("分支需要手动同步");
    expect(divergedZh.message).toContain("分叉");

    const mergeEn = getChangesConflictDialogCopy(
      {
        kind: "merge_conflict",
        currentBranch: "main",
        sourceBranch: "feature/x",
        shouldPush: false,
      },
      enT,
    );
    expect(mergeEn.title).toBe("Merge Conflict Detected");
    expect(mergeEn.message).toContain("feature/x");
  });

  it("builds sync prompts requiring push when shouldPush is true across upstream/branch/generic combinations", () => {
    const withUpstreamZh = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: true,
      },
      zhT,
    );
    expect(withUpstreamZh).toContain("main");
    expect(withUpstreamZh).toContain("origin/main");
    expect(withUpstreamZh).toContain("git push");
    expect(withUpstreamZh).not.toContain("不要执行 git push");

    const withUpstreamEn = buildChangesConflictPrompt(
      {
        kind: "push_diverged",
        currentBranch: "feat/1",
        upstream: "origin/feat/1",
        shouldPush: true,
      },
      enT,
    );
    expect(withUpstreamEn).toContain("feat/1");
    expect(withUpstreamEn).toContain("origin/feat/1");
    expect(withUpstreamEn).toContain("git push");
    expect(withUpstreamEn).not.toContain("do not run git push");

    // currentBranch 有、upstream 无（含纯空白）
    const withBranchZh = buildChangesConflictPrompt(
      {
        kind: "push_diverged",
        currentBranch: "feat/only",
        upstream: "   ",
        shouldPush: true,
      },
      zhT,
    );
    expect(withBranchZh).toContain("feat/only");
    expect(withBranchZh).toContain("执行 git push");

    // 单边反例：currentBranch 无（null 或空白），upstream 有 -> 必须走 Generic，不能插值出空分支
    const onlyUpstreamNullBranchEn = buildChangesConflictPrompt(
      {
        kind: "push_diverged",
        currentBranch: "  ",
        upstream: "origin/main",
        shouldPush: true,
      },
      enT,
    );
    expect(onlyUpstreamNullBranchEn).not.toContain("origin/main");
    expect(onlyUpstreamNullBranchEn).toContain("run git push");

    const genericZh = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: null,
        upstream: null,
        shouldPush: true,
      },
      zhT,
    );
    expect(genericZh).toContain("当前分支与上游同步时存在冲突或分叉");
    expect(genericZh).toContain("执行 git push");
  });

  it("builds pull-only and merge prompts explicitly forbidding git push across branch/upstream combinations", () => {
    const pullWithUpstreamZh = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: false,
      },
      zhT,
    );
    expect(pullWithUpstreamZh).toContain("main");
    expect(pullWithUpstreamZh).toContain("origin/main");
    expect(pullWithUpstreamZh).toContain("不要执行 git push");

    const pullWithBranchEn = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: "dev",
        upstream: null,
        shouldPush: false,
      },
      enT,
    );
    expect(pullWithBranchEn).toContain("dev");
    expect(pullWithBranchEn).toContain("do not run git push");

    // 单边反例：currentBranch 为 null、upstream 非空 -> 走 Generic
    const pullOnlyUpstreamEn = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: null,
        upstream: "origin/dev",
        shouldPush: false,
      },
      enT,
    );
    expect(pullOnlyUpstreamEn).not.toContain("origin/dev");
    expect(pullOnlyUpstreamEn).toContain("do not run git push");

    const pullGenericZh = buildChangesConflictPrompt(
      {
        kind: "pull_conflict",
        currentBranch: null,
        upstream: null,
        shouldPush: false,
      },
      zhT,
    );
    expect(pullGenericZh).toContain("拉取上游更新时存在冲突");
    expect(pullGenericZh).toContain("不要执行 git push");

    const mergeWithBranchZh = buildChangesConflictPrompt(
      {
        kind: "merge_conflict",
        currentBranch: "main",
        sourceBranch: "feature/x",
        shouldPush: false,
      },
      zhT,
    );
    expect(mergeWithBranchZh).toContain("feature/x");
    expect(mergeWithBranchZh).toContain("main");
    expect(mergeWithBranchZh).toContain("不要执行 git push");

    const mergeGenericEn = buildChangesConflictPrompt(
      {
        kind: "merge_conflict",
        currentBranch: "   ",
        sourceBranch: "origin/feature-y",
        shouldPush: false,
      },
      enT,
    );
    expect(mergeGenericEn).toContain("origin/feature-y");
    expect(mergeGenericEn).toContain("into the current branch");
    expect(mergeGenericEn).toContain("do not run git push");
  });
});
