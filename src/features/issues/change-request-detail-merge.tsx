import { useRef, useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingDialog } from "@/components/ui/loading-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import {
  mergeChangeRequest,
  type ChangeRequestDetail,
} from "./change-request-commands";
import { isMerged } from "./change-request-detail-model";

type MergeMethod = "squash" | "merge" | "rebase";
const MERGE_METHOD_ORDER: readonly MergeMethod[] = [
  "merge",
  "rebase",
  "squash",
];

export function ChangeRequestDetailMerge({
  projectId,
  detail,
  onDetail,
}: {
  projectId: number;
  detail: ChangeRequestDetail;
  onDetail: (detail: ChangeRequestDetail) => void;
}): JSX.Element {
  if (isMerged(detail.state)) {
    return <MergedSidebar detail={detail} />;
  }
  return (
    <OpenMergePanel projectId={projectId} detail={detail} onDetail={onDetail} />
  );
}

function MergedSidebar({
  detail,
}: {
  detail: ChangeRequestDetail;
}): JSX.Element {
  const { t } = useI18n();
  return (
    <section className="change-request-panel">
      <div className="change-request-panel__header">
        <h3>{t("issues.changeRequests.merge")}</h3>
        <span className="change-request-chip change-request-chip--merged">
          {t("issues.changeRequests.merged")}
        </span>
      </div>
      <p>
        {t("issues.changeRequests.mergedInto", {
          branch: detail.targetBranch,
        })}
      </p>
      {detail.mergeMethod ? (
        <p>{mergedMethodLabel(detail.mergeMethod, t)}</p>
      ) : null}
      {detail.mergeCommitSha ? (
        <p className="mono">{detail.mergeCommitSha}</p>
      ) : null}
      {detail.sourceBranchDeleted === true ? (
        <p>{t("issues.changeRequests.sourceBranchDeleted")}</p>
      ) : null}
    </section>
  );
}

function OpenMergePanel({
  projectId,
  detail,
  onDetail,
}: {
  projectId: number;
  detail: ChangeRequestDetail;
  onDetail: (detail: ChangeRequestDetail) => void;
}): JSX.Element {
  const { t } = useI18n();
  const allowed = hostAllowsMerge(detail);
  const computing = isComputingMerge(detail);
  const [open, setOpen] = useState(false);
  return (
    <section className="change-request-panel">
      <div className="change-request-panel__header">
        <h3>{t("issues.changeRequests.merge")}</h3>
        <span
          className={`change-request-chip ${allowed ? "change-request-chip--success" : "change-request-chip--danger"}`}
        >
          {computing
            ? t("issues.changeRequests.computingMerge")
            : allowed
              ? t("issues.changeRequests.readyToMerge")
              : t("issues.changeRequests.blocked")}
        </span>
      </div>
      {computing ? <p>{t("issues.changeRequests.computingMerge")}</p> : null}
      {detail.blockingReasons.length > 0 ? (
        <ul>
          {detail.blockingReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      <Button
        type="button"
        disabled={!allowed}
        onClick={() => {
          if (allowed) {
            setOpen(true);
          }
        }}
      >
        {detail.provider === "gitlab"
          ? t("issues.changeRequests.mergeMergeRequest")
          : t("issues.changeRequests.mergePullRequest")}
      </Button>
      {open ? (
        <MergeDialog
          projectId={projectId}
          detail={detail}
          onClose={() => {
            setOpen(false);
          }}
          onDetail={onDetail}
        />
      ) : null}
    </section>
  );
}

function MergeDialog({
  projectId,
  detail,
  onClose,
  onDetail,
}: {
  projectId: number;
  detail: ChangeRequestDetail;
  onClose: () => void;
  onDetail: (detail: ChangeRequestDetail) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [method, setMethod] = useState<MergeMethod>(() =>
    firstSupportedMergeMethod(detail.supportedMergeMethods),
  );
  const [deleteSourceBranch, setDeleteSourceBranch] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const options: Array<{ id: MergeMethod; label: string }> = [
    {
      id: "merge",
      label: t("issues.changeRequests.createMergeCommit"),
    },
    {
      id: "rebase",
      label: t("issues.changeRequests.rebaseMerge"),
    },
    {
      id: "squash",
      label: t("issues.changeRequests.squashMerge"),
    },
  ];
  const selected = options.find((option) => option.id === method) ?? options[0];
  const methodSupported = detail.supportedMergeMethods.includes(method);
  return (
    <>
      <Dialog
        open
        onOpenChange={(next, eventDetails) => {
          if (!next && pending) {
            eventDetails.cancel();
            return;
          }
          if (!next && !pending) {
            onClose();
          }
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("issues.changeRequests.merge")}</DialogTitle>
          </DialogHeader>
          <Select
            value={method}
            onValueChange={(value) => {
              if (
                pending ||
                typeof value !== "string" ||
                !isMergeMethod(value)
              ) {
                return;
              }
              if (!detail.supportedMergeMethods.includes(value)) {
                return;
              }
              setMethod(value);
            }}
          >
            <SelectTrigger
              aria-label={t("issues.changeRequests.mergeMethod")}
              className="w-full"
              disabled={pending}
            >
              <span data-slot="select-value">{selected.label}</span>
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem
                  key={option.id}
                  value={option.id}
                  disabled={
                    pending || !detail.supportedMergeMethods.includes(option.id)
                  }
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label>
            <input
              type="checkbox"
              checked={deleteSourceBranch}
              disabled={pending}
              onChange={(event) => {
                setDeleteSourceBranch(event.target.checked);
              }}
            />
            {t("issues.changeRequests.deleteSourceBranch")}
          </label>
          {error == null ? null : <p role="alert">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={onClose}
            >
              {t("issues.changeRequests.cancel")}
            </Button>
            <Button
              type="button"
              aria-busy={pending}
              disabled={pending || !methodSupported}
              onClick={() => {
                if (
                  pendingRef.current ||
                  !methodSupported ||
                  !hostAllowsMerge(detail)
                ) {
                  return;
                }
                pendingRef.current = true;
                setPending(true);
                setError(null);
                void mergeChangeRequest({
                  projectId,
                  provider: detail.provider,
                  number: detail.number,
                  method,
                  deleteSourceBranch,
                })
                  .then((next) => {
                    onDetail(next);
                    onClose();
                  })
                  .catch((caught: unknown) => {
                    setError(getCommandErrorMessage(caught, t));
                  })
                  .finally(() => {
                    pendingRef.current = false;
                    setPending(false);
                  });
              }}
            >
              {pending
                ? t("issues.changeRequests.merging")
                : t("issues.changeRequests.merge")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <LoadingDialog
        dismissible={false}
        message={t("issues.changeRequests.mergingLoading")}
        open={pending}
      />
    </>
  );
}

function mergedMethodLabel(method: string, t: (key: string) => string): string {
  switch (method.toLowerCase()) {
    case "squash":
      return t("issues.changeRequests.mergedSquashMethod");
    case "merge":
      return t("issues.changeRequests.createMergeCommit");
    case "rebase":
      return t("issues.changeRequests.rebaseMerge");
    default:
      return method;
  }
}

function hostAllowsMerge(detail: ChangeRequestDetail): boolean {
  if (detail.blockingReasons.length > 0) {
    return false;
  }
  if (detail.provider === "gitlab") {
    return detail.mergeable === "mergeable";
  }
  return detail.mergeable === "MERGEABLE";
}

function isComputingMerge(detail: ChangeRequestDetail): boolean {
  if (detail.blockingReasons.length > 0) {
    return false;
  }
  const value = detail.mergeable?.trim() ?? "";
  return value.length === 0 || detail.mergeable === "UNKNOWN";
}

function firstSupportedMergeMethod(supported: readonly string[]): MergeMethod {
  return (
    MERGE_METHOD_ORDER.find((method) => supported.includes(method)) ?? "merge"
  );
}

function isMergeMethod(value: string): value is MergeMethod {
  return value === "merge" || value === "rebase" || value === "squash";
}
