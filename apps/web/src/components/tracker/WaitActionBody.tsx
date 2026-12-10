import type { TrackerWaitAction } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { stepsWithoutCommand } from "./pulseReadability";
import { TrackerLink } from "./TrackerLink";

/**
 * Shared renderer for structured CEO-directed human-only wait actions (`terminal`, `browser`,
 * `errand`) used across both the right sidebar (`DomainPulsePanel`) and chat digest cards
 * (`DecisionDigestCard`) so both surfaces speak one closed vocabulary (Principle 12).
 */
export function WaitActionBody(props: {
  readonly action?: TrackerWaitAction | undefined;
  readonly phase?: string | undefined;
  readonly hubUrl?: string | undefined;
  readonly groupName?: string | undefined;
  /**
   * Keep the face to the why and the one command: numbered steps and `fullText` (the wait's
   * own wording when its headline was shortened) move under a collapsed Details.
   */
  readonly brief?: boolean | undefined;
  readonly fullText?: string | undefined;
}) {
  const { action } = props;
  const gt = useGT();
  const [copied, setCopied] = useState(false);

  const command = action?.kind === "terminal" ? action.command : undefined;
  const actionUrl =
    action?.kind === "browser" ? action.url : action?.kind === "terminal" ? action.url : undefined;
  // A step that only restates the command would show it a second time.
  const allSteps = stepsWithoutCommand(
    action?.kind === "browser"
      ? action.steps
      : action?.kind === "terminal"
        ? action.steps
        : undefined,
    command,
  );
  const brief = props.brief === true;
  const steps = brief ? [] : allSteps;
  const detailSteps = brief ? allSteps : [];
  const context = action?.context;
  const fullText = brief ? props.fullText : undefined;
  const hasDrilldown = Boolean(
    context || props.hubUrl || props.phase || detailSteps.length > 0 || fullText,
  );

  const copyCommand = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      toastManager.add({ type: "success", title: gt("Command copied") });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toastManager.add({ type: "error", title: gt("Could not copy command") });
    }
  };

  if (!action && !hasDrilldown) return null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {action?.why ? (
        <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">{action.why}</p>
      ) : null}

      {command !== undefined ? (
        <div
          data-wait-command="true"
          className="flex min-w-0 items-center justify-between gap-2 border border-border bg-background px-2.5 py-1.5"
        >
          <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs text-foreground">
            {command}
          </code>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="min-h-11 sm:min-h-7"
            onClick={() => void copyCommand()}
            aria-label={gt("Copy command")}
          >
            <CopyIcon className="size-3" aria-hidden />
            {copied ? <T>Copied</T> : <T>Copy</T>}
          </Button>
        </div>
      ) : null}

      {actionUrl !== undefined || steps.length > 0 ? (
        <div data-wait-ui-steps="true" className="flex min-w-0 flex-col gap-1 text-xs">
          {actionUrl !== undefined ? (
            <TrackerLink
              href={actionUrl}
              className="inline-flex min-h-9 max-w-full min-w-0 items-center gap-1 font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6"
            >
              <span className="min-w-0 break-all">{actionUrl}</span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
            </TrackerLink>
          ) : null}
          {steps.length > 0 ? (
            <ol className="flex list-decimal flex-col gap-0.5 pl-4 text-foreground">
              {steps.map((step) => (
                <li key={step} className="wrap-anywhere">
                  {step}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      {hasDrilldown ? (
        <details
          name={props.groupName}
          className="text-xs text-muted-foreground"
          data-wait-drilldown="true"
        >
          <summary className="flex min-h-9 cursor-pointer select-none items-center py-1 text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-6">
            {brief ? <T>Details</T> : <T>Context & details</T>}
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5 leading-relaxed">
            {fullText !== undefined ? (
              <p className="whitespace-pre-wrap wrap-anywhere text-foreground">{fullText}</p>
            ) : null}
            {detailSteps.length > 0 ? (
              <ol
                className="flex list-decimal flex-col gap-0.5 pl-4 text-foreground"
                data-wait-detail-steps="true"
              >
                {detailSteps.map((step) => (
                  <li key={step} className="wrap-anywhere">
                    {step}
                  </li>
                ))}
              </ol>
            ) : null}
            {context !== undefined ? (
              <p className="whitespace-pre-wrap wrap-anywhere">{context}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {props.phase !== undefined ? (
                <span className="font-mono">
                  <T>
                    Phase <Var>{props.phase}</Var>
                  </T>
                </span>
              ) : null}
              {props.hubUrl !== undefined ? (
                <a
                  href={props.hubUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
                >
                  <T>Open in Hub</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </a>
              ) : null}
            </div>
          </div>
        </details>
      ) : null}
    </div>
  );
}
