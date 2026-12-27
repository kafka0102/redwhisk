import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectTerminalShortcutCommandRecord } from "./project-terminal-commands";
import {
  clearProjectTerminalShortcutCommandCacheForTests,
  currentProjectTerminalShortcutCommandGeneration,
  invalidateProjectTerminalShortcutCommands,
  isProjectTerminalShortcutCommandCacheStale,
  publishProjectTerminalShortcutCommands,
  readProjectTerminalShortcutCommands,
  subscribeProjectTerminalShortcutCommands,
} from "./project-terminal-shortcut-command-cache";

function makeCommand(
  projectId: number,
  label = `cmd-${projectId}`,
): ProjectTerminalShortcutCommandRecord[] {
  return [{ id: projectId, projectId, command: label, sortOrder: 0 }];
}

describe("project-terminal-shortcut-command-cache", () => {
  beforeEach(() => {
    clearProjectTerminalShortcutCommandCacheForTests();
  });

  it("caps snapshots at 32, refreshes read hits, and evicts oldest unsubscribed entry", () => {
    for (let projectId = 1; projectId <= 32; projectId += 1) {
      expect(
        publishProjectTerminalShortcutCommands(
          projectId,
          0,
          makeCommand(projectId),
        ),
      ).toBe(true);
    }

    // Read hit refreshes project 1 so project 2 becomes oldest
    expect(readProjectTerminalShortcutCommands(1)[0]?.command).toBe("cmd-1");
    expect(publishProjectTerminalShortcutCommands(33, 0, makeCommand(33))).toBe(
      true,
    );

    expect(readProjectTerminalShortcutCommands(1)[0]?.command).toBe("cmd-1");
    expect(readProjectTerminalShortcutCommands(2)).toEqual([]);
    expect(readProjectTerminalShortcutCommands(33)[0]?.command).toBe("cmd-33");
  });

  it("protects snapshots with active listeners and notifies subscribers until unsubscribed", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeProjectTerminalShortcutCommands(1, listener);

    for (let projectId = 1; projectId <= 33; projectId += 1) {
      publishProjectTerminalShortcutCommands(
        projectId,
        0,
        makeCommand(projectId),
      );
    }

    expect(listener).toHaveBeenCalledTimes(1);
    expect(readProjectTerminalShortcutCommands(1)[0]?.command).toBe("cmd-1");
    expect(readProjectTerminalShortcutCommands(2)).toEqual([]);

    unsubscribe();
    for (let projectId = 34; projectId <= 66; projectId += 1) {
      publishProjectTerminalShortcutCommands(
        projectId,
        0,
        makeCommand(projectId),
      );
    }
    expect(listener).toHaveBeenCalledTimes(1);
    expect(readProjectTerminalShortcutCommands(1)).toEqual([]);
  });

  it("caps generations at 64, refreshes read hits, and rejects stale publications", () => {
    for (let projectId = 1; projectId <= 64; projectId += 1) {
      expect(invalidateProjectTerminalShortcutCommands(projectId)).toBe(1);
    }

    // Read hit refreshes project 1 so project 2 becomes oldest
    expect(currentProjectTerminalShortcutCommandGeneration(1)).toBe(1);
    expect(invalidateProjectTerminalShortcutCommands(65)).toBe(1);

    expect(currentProjectTerminalShortcutCommandGeneration(1)).toBe(1);
    expect(currentProjectTerminalShortcutCommandGeneration(2)).toBe(0);
    expect(publishProjectTerminalShortcutCommands(1, 0, makeCommand(1))).toBe(
      false,
    );
    expect(isProjectTerminalShortcutCommandCacheStale(1)).toBe(false);
    expect(publishProjectTerminalShortcutCommands(1, 1, makeCommand(1))).toBe(
      true,
    );
    invalidateProjectTerminalShortcutCommands(1);
    expect(isProjectTerminalShortcutCommandCacheStale(1)).toBe(true);
  });

  it("protects generations referenced by snapshots or active listeners independently", () => {
    // Project 1 protected only by snapshot (no listener)
    publishProjectTerminalShortcutCommands(1, 0, makeCommand(1));
    invalidateProjectTerminalShortcutCommands(1);

    // Project 2 protected only by listener (no snapshot)
    const unsubscribe = subscribeProjectTerminalShortcutCommands(2, () => {});
    invalidateProjectTerminalShortcutCommands(2);

    for (let projectId = 3; projectId <= 67; projectId += 1) {
      invalidateProjectTerminalShortcutCommands(projectId);
    }

    expect(currentProjectTerminalShortcutCommandGeneration(1)).toBe(1);
    expect(currentProjectTerminalShortcutCommandGeneration(2)).toBe(1);
    expect(currentProjectTerminalShortcutCommandGeneration(3)).toBe(0);
    unsubscribe();
  });
});
