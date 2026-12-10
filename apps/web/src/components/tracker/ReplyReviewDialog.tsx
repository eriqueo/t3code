import { Tabs } from "@base-ui/react/tabs";
import type { EnvironmentId, TrackerDomainPulseDecision } from "@t3tools/contracts";
import { isTrackerProxyRefusal } from "@t3tools/shared/trackerHubProtocol";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { errorText } from "~/state/tracker";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { formatMonthDayTime } from "../../timestampFormat";
import { TRACKER_PUBLIC_URL } from "./tracker.logic";
import { type ManualReplyDecision, withTrackerEricProxy } from "./trackerEricProxy";

interface Review {
  readonly revision: string;
  readonly source: string;
  readonly saved: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly rows: ReadonlyArray<{
    readonly id: string;
    readonly recipient: string;
    readonly excerpt: string;
    readonly draft: string;
    readonly sourceUrl: string;
    readonly crmMessengerLeadId: string;
    readonly postedAt: string;
    readonly capturedAt: string;
  }>;
}

export function ReplyReviewDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly decision: TrackerDomainPulseDecision;
  readonly disabled: boolean;
  readonly onSaved: () => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { project, cardId, title } = props.decision;
  const connection = { environmentId: props.environmentId };
  const [review, setReview] = useState<Review>();
  const [selected, setSelected] = useState("");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [rework, setRework] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);

  const current = review?.rows.find((row) => row.id === selected);
  const crmLead = current?.crmMessengerLeadId;
  const crmUrl = crmLead
    ? `https://crm.hwc.iheartwoodcraft.com/pipeline?lead=${encodeURIComponent(crmLead)}&tab=emails`
    : undefined;
  const decision = review?.saved.find((row) => row.id === selected);
  const text =
    typeof decision?.text === "string" ? decision.text : (texts[selected] ?? current?.draft ?? "");
  const edited = current !== undefined && text !== current.draft;
  const pending = review?.rows.filter((row) => !review.saved.some((saved) => saved.id === row.id));
  const count = pending?.length ?? props.decision.replyReview ?? 0;

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const data = await withTrackerEricProxy(
        (proxy) => proxy.readManualReplyReview(project, cardId),
        connection,
      );
      if (data) {
        setReview(data);
        setSelected(
          data.rows.find((row) => !data.saved.some((saved) => saved.id === row.id))?.id ??
            data.rows[0]?.id ??
            "",
        );
      } else {
        setError(gt("The Tracker review connection is unavailable."));
      }
    } catch (failure) {
      setError(errorText(failure));
    }
    inFlight.current = false;
    setBusy(false);
  }

  async function save(disposition: ManualReplyDecision["disposition"]) {
    if (!review || !current || decision || inFlight.current || !text.trim()) return;
    const note = notes[current.id]?.trim();
    if (disposition === "rework" && !note) return;
    const answer: ManualReplyDecision = {
      id: current.id,
      disposition,
      text,
      ...(disposition === "rework" && note ? { note } : {}),
    };
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (disposition === "approved_for_manual_posting") {
        const copied = navigator.clipboard.writeText(text);
        window.open(current.sourceUrl, "_blank", "noopener,noreferrer");
        await copied;
      }
      const result = await withTrackerEricProxy(async (proxy) => {
        let snapshot = review;
        try {
          await proxy.saveManualReplyReview(project, cardId, snapshot.revision, [answer]);
        } catch (failure) {
          if (!isTrackerProxyRefusal(failure) || failure.code !== "stale-revision") {
            return Promise.reject(failure);
          }
          snapshot = await proxy.readManualReplyReview(project, cardId);
          if (
            JSON.stringify(snapshot.rows) !== JSON.stringify(review.rows) ||
            snapshot.source !== review.source
          ) {
            return Promise.reject(
              new Error(
                gt(
                  "The original review changed. Copy any edits you want to keep before refreshing.",
                ),
              ),
            );
          }
          const previous = snapshot.saved.find((saved) => saved.id === answer.id);
          if (previous) {
            if (
              previous.text === answer.text &&
              previous.disposition === answer.disposition &&
              previous.note === answer.note
            )
              return snapshot;
            return Promise.reject(
              new Error(gt("This reply already has a different decision in Tracker.")),
            );
          }
          await proxy.saveManualReplyReview(project, cardId, snapshot.revision, [answer]);
        }
        return proxy.readManualReplyReview(project, cardId);
      }, connection);
      if (result) {
        setReview(result);
        setRework(false);
        setSelected(
          result.rows.find((row) => !result.saved.some((saved) => saved.id === row.id))?.id ??
            current.id,
        );
        props.onSaved();
      } else {
        setError(gt("The Tracker review connection is unavailable."));
      }
    } catch (failure) {
      setError(errorText(failure));
    }
    inFlight.current = false;
    setBusy(false);
  }

  function status(value: unknown) {
    if (value === "held") return gt("Held");
    if (value === "rework") return gt("Rework requested");
    if (value === "approved_for_manual_posting") return gt("Approved for manual posting");
    if (value === "approved_for_crm_handoff") return gt("Approved to finish in CRM");
    return gt("Pending");
  }

  return (
    <section className="min-w-0 space-y-2 rounded-md border p-3">
      <p className="text-sm font-medium">{title}</p>
      <Dialog
        onOpenChange={(open) => {
          props.onOpenChange(open);
          if (open) void load();
        }}
      >
        <DialogTrigger render={<Button size="sm" disabled={props.disabled} />}>
          {gt("Review ({count})", { count })}
        </DialogTrigger>
        <DialogPopup className="max-w-2xl">
          <DialogTitle>{review?.source || gt("Reply review")}</DialogTitle>
          <DialogPanel>
            {error && <p role="alert">{error}</p>}
            {busy && !review && (
              <p role="status">
                <T>Loading replies…</T>
              </p>
            )}
            {!review && error && (
              <Button onClick={() => void load()}>
                <T>Retry</T>
              </Button>
            )}
            {review && current && (
              <Tabs.Root
                value={selected}
                onValueChange={(id) => {
                  setSelected(String(id));
                  setRework(false);
                }}
              >
                {review.rows.length > 1 && (
                  <Tabs.List className="flex flex-wrap gap-2" aria-label={gt("Replies")}>
                    {review.rows.map((row) => {
                      const saved = review.saved.find((item) => item.id === row.id);
                      return (
                        <Tabs.Tab
                          className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm data-[active]:bg-muted"
                          key={row.id}
                          value={row.id}
                          disabled={busy}
                          aria-label={`${row.recipient} · ${status(saved?.disposition)}`}
                        >
                          <span
                            aria-hidden
                            className={
                              saved
                                ? "size-2 rounded-full bg-foreground"
                                : "size-2 rounded-full border border-current"
                            }
                          />
                          {row.recipient}
                        </Tabs.Tab>
                      );
                    })}
                  </Tabs.List>
                )}
                <Tabs.Panel value={selected} className="space-y-4 pt-4">
                  <div className="space-y-2">
                    <h3 className="font-medium">
                      <T>What they said</T>
                    </h3>
                    <p className="text-sm">
                      {current.recipient} · {review.source}
                      {current.postedAt ? (
                        <> · {formatMonthDayTime(current.postedAt)}</>
                      ) : current.capturedAt ? (
                        <>
                          {" "}
                          ·{" "}
                          {gt("Captured {time}", { time: formatMonthDayTime(current.capturedAt) })}
                        </>
                      ) : null}
                    </p>
                    <blockquote className="whitespace-pre-wrap wrap-break-word rounded-md border p-3 text-sm">
                      {current.excerpt}
                    </blockquote>
                    <a
                      href={current.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm underline"
                    >
                      <T>Open original post</T>
                    </a>
                  </div>
                  <label className="block space-y-1 text-sm">
                    <T>Reply draft</T>
                    {edited && (
                      <span className="ms-2 text-muted-foreground">
                        <T>Edited</T>
                      </span>
                    )}
                    <Textarea
                      maxLength={2000}
                      rows={6}
                      value={text}
                      readOnly={busy || Boolean(decision)}
                      onChange={(event) => setTexts({ ...texts, [selected]: event.target.value })}
                    />
                  </label>
                  {decision ? (
                    <div className="space-y-1">
                      <p role="status">{status(decision.disposition)}</p>
                      {crmUrl && decision.disposition === "approved_for_crm_handoff" && (
                        <Button
                          onClick={() => {
                            setError(undefined);
                            const copied = navigator.clipboard.writeText(text);
                            window.open(crmUrl, "_blank", "noopener,noreferrer");
                            void copied.catch((failure) => setError(errorText(failure)));
                          }}
                        >
                          <T>Copy &amp; Open CRM</T>
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={busy || props.disabled || !text.trim()}
                          onClick={() =>
                            void save(
                              crmUrl ? "approved_for_crm_handoff" : "approved_for_manual_posting",
                            )
                          }
                        >
                          {crmUrl ? (
                            edited ? (
                              <T>Approve Edited Reply for CRM</T>
                            ) : (
                              <T>Approve Reply for CRM</T>
                            )
                          ) : edited ? (
                            <T>Copy Edited Reply &amp; Open Post</T>
                          ) : (
                            <T>Copy &amp; Open Post</T>
                          )}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy || props.disabled}
                          aria-expanded={rework}
                          onClick={() => setRework(!rework)}
                        >
                          <T>Rework…</T>
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy || props.disabled || !text.trim()}
                          onClick={() => void save("held")}
                        >
                          <T>Hold</T>
                        </Button>
                      </div>
                      {rework && (
                        <div className="space-y-2">
                          <label className="block space-y-1">
                            <T>Rework note</T>
                            <Textarea
                              maxLength={500}
                              rows={2}
                              value={notes[selected] ?? ""}
                              onChange={(event) =>
                                setNotes({ ...notes, [selected]: event.target.value })
                              }
                            />
                          </label>
                          <Button
                            disabled={
                              busy || props.disabled || !notes[selected]?.trim() || !text.trim()
                            }
                            onClick={() => void save("rework")}
                          >
                            <T>Request rework</T>
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                  {pending?.length === 0 && (
                    <a
                      className="text-sm underline"
                      href={`${TRACKER_PUBLIC_URL}/p/${encodeURIComponent(project)}/decisions?card=${encodeURIComponent(cardId)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <T>Open saved review</T>
                    </a>
                  )}
                </Tabs.Panel>
              </Tabs.Root>
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </section>
  );
}
