import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { trackerV2Environment, useTrackerV2PlanDraft, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";

/** The one plan Eric and the agents share: rendered Markdown until Edit is pressed. */
export function WorkPlan(props: {
  environmentId: EnvironmentId;
  workId: string;
  /** Null until the plan has loaded. */
  plan: string | null;
  threadRef: ScopedThreadRef | null;
}) {
  const { environmentId, workId, plan } = props;
  const gt = useGT();
  const [draft, setDraft] = useTrackerV2PlanDraft(environmentId, workId);
  const update = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not save the plan`,
  );
  const changedElsewhere = draft !== null && plan !== null && draft.base !== plan;
  const save = async () => {
    if (draft === null) return;
    if (await update.run({ id: workId, plan: draft.text, actor: "eric" })) setDraft(null);
  };

  if (draft === null) {
    if (plan === null) return <Skeleton className="h-40 w-full" />;
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <div>
          <Button
            size="xs"
            variant="outline"
            disabled={update.disabled}
            onClick={() => setDraft({ base: plan, text: plan })}
          >
            <T context="verb: edit the plan">Edit</T>
          </Button>
        </div>
        <ChatMarkdown
          text={plan}
          cwd={undefined}
          environmentId={environmentId}
          threadRef={props.threadRef ?? undefined}
          className="text-sm"
        />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {changedElsewhere ? (
        <p role="status" className="text-sm text-warning-foreground">
          <T>
            This plan was saved by someone else while you were editing. Cancel shows their version;
            saving replaces it with yours.
          </T>
        </p>
      ) : null}
      <Textarea
        autoFocus
        rows={18}
        value={draft.text}
        aria-label={gt`Plan in Markdown`}
        onChange={(event) => setDraft({ base: draft.base, text: event.currentTarget.value })}
      />
      <div className="flex justify-end gap-2">
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={update.pending}
          onClick={() => setDraft(null)}
        >
          <T>Cancel</T>
        </Button>
        {/* Without the current plan, a save could replace someone else's version unseen. */}
        <Button size="xs" disabled={update.disabled || plan === null} onClick={() => void save()}>
          {update.pending ? (
            <T>Saving…</T>
          ) : changedElsewhere ? (
            <T>Replace Their Version</T>
          ) : (
            <T>Save</T>
          )}
        </Button>
      </div>
    </div>
  );
}
