import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type {
  AgentTeamRecord,
  TeamMemberRecord,
} from "@/shared/commands/agent-team-commands";
import type { WorkflowDefinitionRecord } from "@/shared/commands/workflow-commands";
import { I18nProvider } from "@/shared/i18n/i18n";
import { StudioTeamsList } from "./teams/studio-teams-list";

interface ParsedCssRule {
  selector: string;
  body: string;
}

const STUDIO_CSS_PATH = resolve(process.cwd(), "src/shared/styles/studio.css");

function parseTopLevelCssRules(css: string): ParsedCssRule[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: ParsedCssRule[] = [];
  let cursor = 0;

  while (cursor < withoutComments.length) {
    const openIndex = withoutComments.indexOf("{", cursor);
    if (openIndex === -1) {
      break;
    }

    const header = withoutComments.slice(cursor, openIndex).trim();
    let depth = 1;
    let index = openIndex + 1;

    while (index < withoutComments.length && depth > 0) {
      const char = withoutComments[index];
      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
      }
      index += 1;
    }

    const body = withoutComments.slice(openIndex + 1, index - 1).trim();
    if (!header.startsWith("@")) {
      for (const part of header.split(",")) {
        const selector = part.trim().replace(/\s+/g, " ");
        if (selector) {
          rules.push({ selector, body });
        }
      }
    }
    cursor = index;
  }

  return rules;
}

function getDeclarationValues(
  rules: readonly ParsedCssRule[],
  selector: string,
  property: string,
): string[] {
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "gi");
  const values: string[] = [];

  for (const rule of rules) {
    if (rule.selector !== selector) {
      continue;
    }
    for (const match of rule.body.matchAll(pattern)) {
      const rawValue = match[1];
      if (rawValue !== undefined) {
        values.push(rawValue.trim().replace(/\s+/g, " "));
      }
    }
  }

  return values;
}

function makeMember(
  overrides: Partial<TeamMemberRecord> = {},
): TeamMemberRecord {
  return {
    id: 101,
    teamId: 1,
    name: "架构师",
    abbr: "架",
    avatarColor: "#0f766e",
    summary: "负责架构评审",
    agentProfileId: 11,
    defaultModel: null,
    toolPermission: "read_only",
    instructions: "",
    sortOrder: 0,
    requiredSkillIds: [],
    availableSkillIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 1,
    name: "核心研发小队",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [
      makeMember(),
      makeMember({
        id: 102,
        name: "待绑定成员",
        abbr: "待",
        agentProfileId: null,
        sortOrder: 1,
      }),
    ],
    runCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const DARK_EXPECTED_BACKGROUNDS: readonly {
  selector: string;
  background: string;
}[] = [
  {
    selector: ':root[data-theme="dark"] .studio-entity-card',
    background: "var(--color-app)",
  },
  {
    selector: ':root[data-theme="dark"] .studio-entity-card:hover',
    background:
      "color-mix(in srgb, var(--color-surface) 60%, var(--color-app))",
  },
  {
    selector: ':root[data-theme="dark"] .studio-entity-card__footer',
    background:
      "color-mix(in srgb, var(--color-surface) 45%, var(--color-app))",
  },
  {
    selector: ':root[data-theme="dark"] .studio-stat-strip',
    background:
      "color-mix(in srgb, var(--color-surface) 45%, var(--color-app))",
  },
  {
    selector: ':root[data-theme="dark"] .studio-node-pill',
    background:
      "color-mix(in srgb, var(--color-surface) 75%, var(--color-app))",
  },
  {
    selector: ':root[data-theme="dark"] .studio-member-chip',
    background:
      "color-mix(in srgb, var(--color-surface) 75%, var(--color-app))",
  },
  {
    selector: ':root[data-theme="dark"] .studio-search-mini',
    background: "var(--color-app)",
  },
  {
    selector: ':root[data-theme="dark"] .studio-seg-ctrl',
    background: "var(--color-app)",
  },
  {
    selector: ':root[data-theme="dark"] .studio-card-foot-bar',
    background: "transparent",
  },
];

const LIGHT_EXPECTED_BACKGROUNDS: readonly {
  selector: string;
  background: string;
}[] = [
  {
    selector: ".studio-entity-card",
    background: "var(--color-surface)",
  },
  {
    selector: ".studio-entity-card:hover",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-entity-card__footer",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-stat-strip",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-node-pill",
    background: "var(--color-surface)",
  },
  {
    selector: ".studio-member-chip",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-search-mini",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-seg-ctrl",
    background: "var(--color-surface-panel)",
  },
  {
    selector: ".studio-card-foot-bar",
    background: "var(--color-surface)",
  },
];

describe("studio dark cards theme", () => {
  it("defines dark surface hierarchy overrides without hardcoded hex colors", () => {
    const css = readFileSync(STUDIO_CSS_PATH, "utf8");
    const rules = parseTopLevelCssRules(css);

    for (const expected of DARK_EXPECTED_BACKGROUNDS) {
      expect(
        getDeclarationValues(rules, expected.selector, "background"),
        expected.selector,
      ).toEqual([expected.background]);
    }

    const darkRules = rules.filter((rule) =>
      rule.selector.startsWith(':root[data-theme="dark"]'),
    );
    expect(darkRules.length).toBeGreaterThanOrEqual(
      DARK_EXPECTED_BACKGROUNDS.length,
    );
    for (const rule of darkRules) {
      expect(rule.body, rule.selector).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it("keeps light default studio card surface rules intact", () => {
    const css = readFileSync(STUDIO_CSS_PATH, "utf8");
    const rules = parseTopLevelCssRules(css);

    for (const expected of LIGHT_EXPECTED_BACKGROUNDS) {
      expect(
        getDeclarationValues(rules, expected.selector, "background"),
        expected.selector,
      ).toEqual([expected.background]);
    }
  });

  it("uses studio-member-chip for bound members and keeps warning styles for unbound members", () => {
    const workflows: WorkflowDefinitionRecord[] = [];
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsList
          teams={[makeTeam()]}
          workflows={workflows}
          onOpenDetail={vi.fn<(teamId: number) => void>()}
          onRequestDelete={vi.fn<(team: AgentTeamRecord) => void>()}
          onCreateTeam={vi
            .fn<(name: string, description: string) => Promise<unknown>>()
            .mockResolvedValue(null)}
        />
      </I18nProvider>,
    );

    const boundChip = screen.getByText("架构师");
    expect(boundChip).toHaveClass(
      "studio-member-chip",
      "border-border",
      "text-foreground",
    );
    expect(boundChip).not.toHaveClass("bg-[var(--color-surface-panel)]");
    expect(boundChip).not.toHaveClass("border-[var(--color-warning)]");
    expect(boundChip).not.toHaveClass("bg-[var(--color-warning-muted)]");
    expect(boundChip).not.toHaveClass("text-[var(--color-warning)]");

    const unboundChip = screen.getByText("待绑定成员");
    expect(unboundChip).not.toHaveClass("studio-member-chip");
    expect(unboundChip).toHaveClass(
      "border-[var(--color-warning)]",
      "bg-[var(--color-warning-muted)]",
      "text-[var(--color-warning)]",
    );
  });
});
