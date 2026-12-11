import { Tabs } from "@base-ui/react/tabs";
import type { EnvironmentId, TrackerDomainPulseDecision } from "@t3tools/contracts";
import { hubRecord, hubText, isTrackerProxyRefusal } from "@t3tools/shared/trackerHubProtocol";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { errorText } from "~/state/tracker";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { formatMonthDayTime } from "../../timestampFormat";
import { TRACKER_PUBLIC_URL } from "./tracker.logic";
import {
  type ManualReplyDecision,
  type MessengerPreview,
  withTrackerEricProxy,
} from "./trackerEricProxy";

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
    readonly crmMessengerPsid: string;
    readonly crmMessengerSend: boolean;
    readonly postedAt: string;
    readonly capturedAt: string;
  }>;
}

function messengerStatus(decision: Readonly<Record<string, unknown>> | undefined) {
  return hubText(hubRecord(decision?.crmSend).status);
}

function retryable(decision: Readonly<Record<string, unknown>> | undefined) {
  return ["failed", "refused", "not_found"].includes(messengerStatus(decision));
}

function waitingForReceipt(decision: Readonly<Record<string, unknown>>) {
  return ["queued", "checking", "unavailable", "sending", "uncertain", "conflict"].includes(
    messengerStatus(decision),
  );
}

function nextEditable(review: Review) {
  return review.rows.find((row) => {
    const decision = review.saved.find((saved) => saved.id === row.id);
    return !decision || retryable(decision);
  })?.id;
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
  const [open, setOpen] = useState(false);
  const [receiptError, setReceiptError] = useState(false);
  const [preview, setPreview] = useState<{
    readonly key: string;
    readonly data?: MessengerPreview;
    readonly error?: string;
  }>();
  const previewRequest = useRef(0);
  const [selected, setSelected] = useState("");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [rework, setRework] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);

  const current = review?.rows.find((row) => row.id === selected);
  const crmLead = current?.crmMessengerLeadId;
  const direct = current?.crmMessengerSend === true;
  const crmUrl = crmLead
    ? `https://crm.hwc.iheartwoodcraft.com/pipeline?lead=${encodeURIComponent(crmLead)}&tab=emails`
    : undefined;
  const decision = review?.saved.find((row) => row.id === selected);
  const needsReview = !decision || retryable(decision);
  const text = needsReview
    ? (texts[selected] ??
      (typeof decision?.text === "string" ? decision.text : (current?.draft ?? "")))
    : typeof decision.text === "string"
      ? decision.text
      : (current?.draft ?? "");
  const edited = current !== undefined && text !== current.draft;
  const count = props.decision.replyReview ?? 0;
  const keyFor = (
    row: Review["rows"][number],
    saved: Readonly<Record<string, unknown>> | undefined,
  ) => JSON.stringify([row, hubText(hubRecord(saved?.crmSend).requestId)]);
  const previewKey = direct && current && needsReview ? keyFor(current, decision) : "";
  const shownPreview = preview?.key === previewKey ? preview : undefined;
  const hasPendingSend = review?.saved.some(waitingForReceipt) === true;
  const { environmentId, onSaved } = props;

  function selectRow(snapshot: Review, id: string) {
    setSelected(id);
    const serial = ++previewRequest.current;
    const row = snapshot.rows.find((item) => item.id === id);
    const saved = snapshot.saved.find((item) => item.id === id);
    if (!row?.crmMessengerSend || (saved && !retryable(saved))) {
      setPreview(undefined);
      return;
    }
    const key = keyFor(row, saved);
    setPreview({ key });
    void withTrackerEricProxy(
      (proxy) => proxy.readMessengerPreview(project, cardId, id),
      connection,
    ).then(
      (data) => {
        if (serial !== previewRequest.current) return;
        if (data?.proof && JSON.stringify(data.row) !== JSON.stringify(row)) {
          setPreview({
            key,
            error: gt("The draft changed. Refresh the review and read it again."),
          });
          return;
        }
        setPreview(
          data
            ? { key, data }
            : { key, error: gt("The Messenger review connection is unavailable.") },
        );
      },
      (failure: unknown) => {
        if (serial === previewRequest.current) setPreview({ key, error: errorText(failure) });
      },
    );
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the receipt polling timer while the review is open.
  useEffect(() => {
    if (!open || !hasPendingSend) return;
    let active = true;
    let reading = false;
    const poll = window.setInterval(() => {
      if (reading || inFlight.current) return;
      reading = true;
      void withTrackerEricProxy((proxy) => proxy.readManualReplyReview(project, cardId), {
        environmentId,
      })
        .then(
          (data) => {
            if (!active || inFlight.current) return;
            setReceiptError(!data);
            if (data) setReview(data);
          },
          () => {
            if (active) setReceiptError(true);
          },
        )
        .finally(() => {
          reading = false;
        });
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [cardId, environmentId, hasPendingSend, open, project]);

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
        selectRow(data, nextEditable(data) ?? data.rows[0]?.id ?? "");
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
    if (!review || !current || !needsReview || inFlight.current || !text.trim()) return;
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
          if (previous && !retryable(previous)) {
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
        selectRow(result, nextEditable(result) ?? current.id);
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

  async function sendMessenger() {
    const messenger = shownPreview?.data;
    if (!current || !messenger?.proof || inFlight.current || !text.trim()) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    setPreview(undefined);
    try {
      const result = await withTrackerEricProxy(async (proxy) => {
        await proxy.confirmMessenger(project, cardId, current.id, messenger, text);
        return proxy.readManualReplyReview(project, cardId);
      }, connection);
      if (result) {
        setReview(result);
        selectRow(result, nextEditable(result) ?? current.id);
        setRework(false);
        onSaved();
      } else {
        setError(gt("The Messenger review connection is unavailable."));
      }
    } catch (failure) {
      setError(errorText(failure));
      // Re-read before any further click. This recovers a lost POST response and
      // gives Eric a chance to inspect any changed original.
      try {
        const fresh = await withTrackerEricProxy(
          (proxy) => proxy.readManualReplyReview(project, cardId),
          connection,
        );
        if (fresh) {
          setReview(fresh);
          selectRow(fresh, current.id);
        }
      } catch {
        // The saved decision will be read on reopening or refreshing.
      }
    }
    inFlight.current = false;
    setBusy(false);
  }

  function status(saved: Readonly<Record<string, unknown>> | undefined) {
    switch (saved?.disposition) {
      case "held":
        return gt("Held");
      case "rework":
        return gt("Rework requested");
      case "approved_for_manual_posting":
        return gt("Approved for manual posting");
      case "approved_for_crm_handoff":
        return gt("Approved to finish in CRM");
      case "crm_messenger_send":
        switch (messengerStatus(saved)) {
          case "sent":
            return gt("Sent in Messenger");
          case "failed":
          case "refused":
          case "not_found":
            return gt("Messenger reply not sent");
          case "uncertain":
            return gt("Messenger delivery uncertain");
          case "conflict":
            return gt("Messenger receipt conflict");
          default:
            return gt("Checking Messenger delivery…");
        }
      default:
        return gt("Pending");
    }
  }

  return (
    <section className="min-w-0 space-y-2 rounded-md border p-3">
      <p className="text-sm font-medium">{title}</p>
      {Boolean(props.decision.messengerReviewAttention) && (
        <p className="text-sm">
          <T>Check Messenger delivery</T>
        </p>
      )}
      <Dialog
        onOpenChange={(open) => {
          props.onOpenChange(open);
          setOpen(open);
          if (open) {
            setReceiptError(false);
            void load();
          }
        }}
      >
        <DialogTrigger render={<Button size="sm" disabled={props.disabled} />}>
          {count ? gt("Review ({count})", { count }) : gt("View saved review")}
        </DialogTrigger>
        <DialogPopup className="max-w-2xl">
          <DialogTitle>{review?.source || gt("Reply review")}</DialogTitle>
          <DialogPanel>
            {error && <p role="alert">{error}</p>}
            {hasPendingSend && receiptError && (
              <p role="status">
                <T>Tracker could not check the Messenger receipt. It will keep checking.</T>
              </p>
            )}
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
                  selectRow(review, String(id));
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
                          aria-label={`${row.recipient} · ${status(saved)}`}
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
                      href={direct && crmUrl ? crmUrl : current.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm underline"
                    >
                      {direct ? <T>Open Messenger conversation</T> : <T>Open original post</T>}
                    </a>
                  </div>
                  {direct && shownPreview?.data?.newest.date && (
                    <div className="space-y-2">
                      <h3 className="font-medium">
                        <T>Latest in Messenger</T>
                      </h3>
                      <p className="text-sm">
                        {shownPreview.data.newest.direction === "out" ? (
                          <T>Heartwood Craft</T>
                        ) : (
                          shownPreview.data.name || current.recipient
                        )}
                        {" · "}
                        {formatMonthDayTime(shownPreview.data.newest.date)}
                      </p>
                      <blockquote className="whitespace-pre-wrap wrap-break-word rounded-md border p-3 text-sm">
                        {shownPreview.data.newest.text || (
                          <T>Message has no text. Open Messenger to see it.</T>
                        )}
                      </blockquote>
                    </div>
                  )}
                  {shownPreview && !shownPreview.data && !shownPreview.error && (
                    <p role="status">
                      <T>Checking Messenger conversation…</T>
                    </p>
                  )}
                  {shownPreview?.data?.message && <p role="status">{shownPreview.data.message}</p>}
                  {direct && needsReview && (!shownPreview || shownPreview.error) && (
                    <div>
                      {shownPreview?.error && <p role="alert">{shownPreview.error}</p>}
                      <Button variant="outline" onClick={() => void load()}>
                        <T>Refresh reply review</T>
                      </Button>
                    </div>
                  )}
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
                      readOnly={busy || !needsReview}
                      onChange={(event) => setTexts({ ...texts, [selected]: event.target.value })}
                    />
                  </label>
                  {decision && (
                    <div className="space-y-1">
                      <p role="status">{status(decision)}</p>
                      {hubText(hubRecord(decision.crmSend).message) && (
                        <p>{hubText(hubRecord(decision.crmSend).message)}</p>
                      )}
                      {crmUrl && ["uncertain", "conflict"].includes(messengerStatus(decision)) && (
                        <a
                          href={crmUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sm underline"
                        >
                          <T>Check delivery in CRM</T>
                        </a>
                      )}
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
                  )}
                  {needsReview && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={
                            busy ||
                            props.disabled ||
                            !text.trim() ||
                            (direct && !shownPreview?.data?.proof)
                          }
                          onClick={() =>
                            direct
                              ? void sendMessenger()
                              : void save(
                                  crmUrl
                                    ? "approved_for_crm_handoff"
                                    : "approved_for_manual_posting",
                                )
                          }
                        >
                          {direct ? (
                            edited ? (
                              <T>Save &amp; Send</T>
                            ) : (
                              <T>Send as is</T>
                            )
                          ) : crmUrl ? (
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
                  {review.rows.every((row) =>
                    review.saved.some((saved) => saved.id === row.id),
                  ) && (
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
