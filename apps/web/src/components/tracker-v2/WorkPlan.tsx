import { useAtom } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef, TrackerV2WorkDetail } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { trackerV2Environment, trackerV2PlanDraftAtom, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

/** The one plan Eric and the agents share: rendered Markdown until Edit is pressed. */
export function WorkPlan(props: {
  environmentId: EnvironmentId;
  work: Pick<TrackerV2WorkDetail, "id" | "plan">;
  threadRef: ScopedThreadRef | null;
}) {
  const { environmentId, work } = props;
  const gt = useGT();
  const [draft, setDraft] = useAtom(trackerV2PlanDraftAtom(`${environmentId}\n${work.id}`));
  const update = useTrackerV2Write(
    environmentId,
    trackerV2Environment.workUpdate,
    gt`Could not save the plan`,
  );
  const changedElsewhere = draft !== null && draft.base !== work.plan;
  const save = async () => {
    if (draft === null) return;
    if (await update.run({ id: work.id, plan: draft.text, actor: "eric" })) setDraft(null);
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="flex-1 font-medium text-sm">
          <T context="a work item's written plan">Plan</T>
        </h3>
        {draft === null ? (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={update.disabled}
            onClick={() => setDraft({ base: work.plan, text: work.plan })}
          >
            <T context="verb: edit the plan">Edit</T>
          </Button>
        ) : (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={update.pending}
              onClick={() => setDraft(null)}
            >
              <T>Cancel</T>
            </Button>
            <Button size="xs" disabled={update.disabled} onClick={() => void save()}>
              {update.pending ? (
                <T>Saving…</T>
              ) : changedElsewhere ? (
                <T>Replace Their Version</T>
              ) : (
                <T>Save</T>
              )}
            </Button>
          </>
        )}
      </div>
      {draft !== null ? (
        <>
          {changedElsewhere ? (
            <p role="status" className="text-sm text-warning-foreground">
              <T>
                This plan was saved by someone else while you were editing. Cancel shows their
                version; saving replaces it with yours.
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
        </>
      ) : work.plan.trim() === "" ? (
        <p className="text-muted-foreground text-sm">
          <T>No plan yet.</T>
        </p>
      ) : (
        <ChatMarkdown
          text={work.plan}
          cwd={undefined}
          environmentId={environmentId}
          threadRef={props.threadRef ?? undefined}
          className="text-sm"
        />
      )}
    </section>
  );
}
