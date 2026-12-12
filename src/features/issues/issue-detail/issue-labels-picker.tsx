import { Check, Tag } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { IssueLabelRecord } from "../issue-commands";

export function IssueLabelsPicker({
  availableLabels,
  isLoading,
  labelIds,
  labelsErrorMessage,
  onChange,
  onOpenProjectLabelsSettings,
}: {
  availableLabels: IssueLabelRecord[];
  isLoading: boolean;
  labelIds: number[];
  labelsErrorMessage: string | null;
  onChange: (labelIds: number[]) => void;
  onOpenProjectLabelsSettings: () => void;
}) {
  const { messages } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectedLabels = labelIds
    .map((labelId) =>
      availableLabels.find((labelOption) => labelOption.id === labelId),
    )
    .filter((label): label is IssueLabelRecord => label !== undefined);
  const hasAvailableLabels = availableLabels.length > 0;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    window.addEventListener("mousedown", handlePointerDown);
    return () => window.removeEventListener("mousedown", handlePointerDown);
  }, [isOpen]);

  function toggleLabel(labelId: number) {
    onChange(
      labelIds.includes(labelId)
        ? labelIds.filter((value) => value !== labelId)
        : [...labelIds, labelId],
    );
  }

  function openLabelsSettings() {
    setIsOpen(false);
    onOpenProjectLabelsSettings();
  }

  return (
    <div
      className="issue-label-picker issue-label-picker--toolbar"
      ref={rootRef}
    >
      <button
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={messages.issues.addLabel}
        className="issue-editor-toolbar__icon-button"
        type="button"
        onClick={() => setIsOpen((current) => !current)}
      >
        <Tag aria-hidden="true" size={15} strokeWidth={1.9} />
      </button>
      <div className="issue-label-picker__inline">
        <div className="issue-label-picker__trigger-area">
          <div className="issue-label-picker__selected">
            {selectedLabels.map((label) => (
              <span
                key={label.id}
                className="issue-label-chip"
                style={{ backgroundColor: label.color }}
              >
                <span>{label.name}</span>
              </span>
            ))}
          </div>
        </div>
        {isOpen ? (
          <div
            className="issue-label-picker__menu issue-label-picker__menu--dropdown"
            role="listbox"
          >
            {labelsErrorMessage ? (
              <p className="issue-label-picker__state">{labelsErrorMessage}</p>
            ) : isLoading ? (
              <p className="issue-label-picker__state">
                {messages.issues.labelsLoading}
              </p>
            ) : hasAvailableLabels ? (
              <>
                <div className="issue-label-picker__options">
                  {availableLabels.map((label) => {
                    const isSelected = labelIds.includes(label.id);

                    return (
                      <button
                        key={label.id}
                        aria-selected={isSelected}
                        className="issue-label-picker__option issue-label-picker__option--simple"
                        role="option"
                        tabIndex={-1}
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => toggleLabel(label.id)}
                      >
                        <span
                          className="issue-label-picker__option-color-dot"
                          style={{ backgroundColor: label.color }}
                          aria-hidden="true"
                        />
                        <span className="issue-label-picker__option-name">
                          {label.name}
                        </span>
                        {isSelected ? (
                          <Check
                            className="issue-label-picker__option-check-simple"
                            aria-hidden="true"
                            size={14}
                            strokeWidth={2}
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div
                  className="issue-label-picker__divider"
                  aria-hidden="true"
                />
                <button
                  className="issue-label-picker__action"
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={openLabelsSettings}
                >
                  {messages.issues.editLabels}
                </button>
              </>
            ) : (
              <button
                className="issue-label-picker__action"
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={openLabelsSettings}
              >
                {messages.issues.addLabel}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
