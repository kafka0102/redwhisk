import { describe, expect, it, vi } from "vitest";

vi.mock("../../assets/images/codex.svg", () => ({ default: "mock-codex.svg" }));
vi.mock("../../assets/images/claude.svg", () => ({
  default: "mock-claude.svg",
}));
vi.mock("../../assets/images/opencode.svg", () => ({
  default: "mock-opencode.svg",
}));
vi.mock("../../assets/images/grok.svg", () => ({ default: "mock-grok.svg" }));
vi.mock("../../assets/images/antigravity.png", () => ({
  default: "mock-antigravity.png",
}));

import {
  formatAgentTypeLabel,
  getAgentAbbr,
  getAgentLogoSrc,
} from "./agent-visuals";

describe("shared/agents/agent-visuals", () => {
  it("maps labels and logos with fallback", () => {
    expect(formatAgentTypeLabel("codex")).toBe("Codex");
    expect(formatAgentTypeLabel("custom")).toBe("custom");
    expect(getAgentLogoSrc("antigravity")).toBe("mock-antigravity.png");
    expect(getAgentLogoSrc("custom")).toBe("mock-codex.svg");
  });

  it("returns 2-char abbreviations for known types and falls back cleanly", () => {
    expect(getAgentAbbr("claude")).toBe("CC");
    expect(getAgentAbbr("claude_code")).toBe("CC");
    expect(getAgentAbbr("codex")).toBe("CX");
    expect(getAgentAbbr("opencode")).toBe("OC");
    expect(getAgentAbbr("grok")).toBe("GK");
    expect(getAgentAbbr("antigravity")).toBe("AG");
    expect(getAgentAbbr("deepseek")).toBe("DS");
    expect(getAgentAbbr("custom", "My Agent")).toBe("MY");
    expect(getAgentAbbr("custom")).toBe("CU");
    expect(getAgentAbbr("", "")).toBe("AG");
  });
});
