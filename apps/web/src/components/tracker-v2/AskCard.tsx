import type { EnvironmentId, TrackerV2Ask } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { cn } from "~/lib/utils";
import { trackerV2Environment, useTrackerV2Write } from "~/state/trackerV2";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

/**
 * One open question, answered in place: pressing a choice sends it with whatever the note holds.
 * With the card itself focused, the number keys press the choices.
 */
export function AskCard(props: {
  environmentId: EnvironmentId;
  ask: TrackerV2Ask;
  /** Names the work the question belongs to, where the page around it does not. */
  context?: ReactNode;
}) {
  const { ask } = props;
  const gt = useGT();
  const cardRef = useRef<HTMLElement>(null);
  const [note, setNote] = useState("");
  const answer = useTrackerV2Write(
    props.environmentId,
    trackerV2Environment.askAnswer,
    gt`Could not save your answer`,
  );
  const dismiss = useTrackerV2Write(
    props.environmentId,
    trackerV2Environment.askDismiss,
    gt`Could not dismiss the question`,
  );
  const disabled = answer.disabled || dismiss.disabled;
  const trimmedNote = note.trim();

  // The answered card may be gone before the write returns, so its neighbour is found first.
  const settle = async (send: () => Promise<boolean>) => {
    const card = cardRef.current;
    const hadFocus = card?.contains(card.ownerDocument.activeElement) === true;
    const item = card?.closest("li");
    const neighbour = (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector(
      "[data-ask]",
    );
    if ((await send()) && hadFocus && neighbour instanceof HTMLElement) neighbour.focus();
  };
  const submit = (optionId: string | null) =>
    void settle(() =>
      answer.run({
        id: ask.id,
        optionId,
        note: trimmedNote === "" ? null : trimmedNote,
        by: "eric",
      }),
    );
  const pressNumber = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || disabled) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const option = /^[1-9]$/.test(event.key) ? ask.options[Number(event.key) - 1] : undefined;
    if (option === undefined) return;
    event.preventDefault();
    submit(option.id);
  };

  return (
    <article
      ref={cardRef}
      data-ask={ask.id}
      tabIndex={0}
      aria-label={ask.title}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 outline-none focus:ring-2 focus:ring-ring focus:ring-inset"
      onKeyDown={pressNumber}
    >
      <header className="flex min-w-0 flex-col gap-1">
        {props.context}
        <h3 className="font-medium text-sm wrap-anywhere">{ask.title}</h3>
        <ChatMarkdown
          text={ask.question}
          cwd={undefined}
          environmentId={props.environmentId}
          className="text-muted-foreground text-sm"
        />
      </header>
      {ask.options.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {ask.options.map((option, index) => (
            <li key={option.id}>
              <button
                type="button"
                disabled={disabled}
                className="flex min-h-11 w-full items-baseline gap-3 rounded-md border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-64 sm:min-h-9"
                onClick={() => submit(option.id)}
              >
                <span aria-hidden className="text-muted-foreground text-xs tabular-nums">
                  {index + 1}
                </span>
                <span className="min-w-0 wrap-anywhere">
                  <span className={cn(option.recommended && "font-bold italic")}>
                    {option.label}
                  </span>
                  {option.detail ? (
                    <span className="block text-muted-foreground text-xs">{option.detail}</span>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmedNote !== "" && !disabled) submit(null);
        }}
      >
        <Input
          size="sm"
          value={note}
          disabled={disabled}
          aria-label={gt`Note for ${{ title: ask.title }}`}
          placeholder={
            ask.options.length > 0 ? gt`Optional note, sent with your choice` : gt`Your answer`
          }
          onChange={(event) => setNote(event.currentTarget.value)}
        />
        {trimmedNote !== "" ? (
          <Button type="submit" size="sm" variant="outline" disabled={disabled}>
            {ask.options.length > 0 ? <T>Send Note Only</T> : <T>Answer</T>}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() =>
            void settle(() => dismiss.run({ id: ask.id, reason: trimmedNote || null, by: "eric" }))
          }
        >
          <T>Dismiss</T>
        </Button>
      </form>
    </article>
  );
}
