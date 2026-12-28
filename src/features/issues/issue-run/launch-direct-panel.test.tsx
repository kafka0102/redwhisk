import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { LaunchDirectPanel } from "./launch-direct-panel";

function renderPanel({
  isLoadingProfiles,
  disabled,
}: {
  isLoadingProfiles: boolean;
  disabled: boolean;
}) {
  return render(
    <I18nProvider fixedLocale="zh">
      <LaunchDirectPanel
        profiles={[]}
        selectedProfileId={null}
        lockedProfileId={null}
        isLoadingProfiles={isLoadingProfiles}
        disabled={disabled}
        models={[]}
        isModelReadOnly={false}
        selectedModelId={null}
        isLoadingModels={false}
        modelError={null}
        orderedSkills={[]}
        recommendedSkillIds={[]}
        selectedSkillId={null}
        profileSelectRef={createRef<HTMLButtonElement>()}
        onSelectProfile={vi.fn()}
        onSelectModel={vi.fn()}
        onRefreshModels={vi.fn()}
        onSelectSkill={vi.fn()}
      />
    </I18nProvider>,
  );
}

describe("LaunchDirectPanel skill combobox disabled state", () => {
  it("disables skill combobox when isLoadingProfiles is true alone", () => {
    renderPanel({ isLoadingProfiles: true, disabled: false });
    expect(screen.getByRole("combobox", { name: "执行技能" })).toBeDisabled();
  });

  it("disables skill combobox when disabled is true alone", () => {
    renderPanel({ isLoadingProfiles: false, disabled: true });
    expect(screen.getByRole("combobox", { name: "执行技能" })).toBeDisabled();
  });

  it("enables skill combobox when both isLoadingProfiles and disabled are false", () => {
    renderPanel({ isLoadingProfiles: false, disabled: false });
    expect(screen.getByRole("combobox", { name: "执行技能" })).toBeEnabled();
  });
});
