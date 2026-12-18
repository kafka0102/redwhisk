import { lazy, Suspense, type ComponentProps, type JSX } from "react";

import { CenteredLoading } from "@/components/ui/centered-loading";

const IssueReadOnlyPage = lazy(async () => {
  const module = await import("./issue-detail/issue-read-only-page");
  return { default: module.IssueReadOnlyPage };
});

export function IssuesActivityReadonlySlot({
  loadingLabel,
  ...page
}: ComponentProps<typeof IssueReadOnlyPage> & {
  loadingLabel: string;
}): JSX.Element {
  return (
    <Suspense
      fallback={
        <CenteredLoading
          className="activity-surface__loading"
          label={loadingLabel}
        />
      }
    >
      <IssueReadOnlyPage {...page} />
    </Suspense>
  );
}
