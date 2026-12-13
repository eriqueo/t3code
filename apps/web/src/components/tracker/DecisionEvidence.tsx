import { TrackerWorkId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { TRACKER_PUBLIC_URL } from "./tracker.logic";

const isProject = Schema.is(TrackerWorkId);

export function DecisionEvidence({
  context,
  project,
}: {
  context?: string | undefined;
  project?: string | undefined;
}) {
  const gt = useGT();
  if (!context) return null;
  const risks = new Map([
    ["Blast radius", gt`Blast radius`],
    ["Behavior", gt`Behavior`],
    ["Undo", gt`Undo`],
    ["Evidence", gt`Evidence`],
    ["Sensitivity", gt`Sensitivity`],
    ["Novelty", gt`Novelty`],
    ["Dependencies", gt`Dependencies`],
  ]);
  const proof = new Map([
    ["Tested", gt`Tested`],
    ["Proven", gt`Proven`],
    ["Live", gt`Observed in production`],
    ["Unchecked", gt`Unchecked`],
  ]);
  const labels = new Map(
    [...risks.keys(), ...proof.keys(), "Screenshot"].map(
      (label) => [label.toLowerCase(), label] as const,
    ),
  );
  const entries = Array.from(new Set(context.split(/\r?\n/)))
    .map((line) => {
      const split = line.indexOf(":");
      const name = labels.get(line.slice(0, split).trim().toLowerCase());
      const value = line.slice(split + 1).trim();
      if (split < 1 || !name || !value) return null;
      if (risks.has(name) && /^(high|medium|low)$/i.test(value)) {
        const level = value.toLowerCase();
        return (
          <span className="inline-flex items-center gap-1" key={line}>
            {risks.get(name)}
            <Badge
              variant={level === "high" ? "error" : level === "medium" ? "warning" : "success"}
            >
              {level === "high" ? gt`High` : level === "medium" ? gt`Medium` : gt`Low`}
            </Badge>
          </span>
        );
      }
      if (proof.has(name))
        return (
          <div key={line} className="w-full wrap-anywhere">
            <Badge variant={name === "Unchecked" ? "warning" : "outline"}>{proof.get(name)}</Badge>{" "}
            <span>{value}</span>
          </div>
        );
      if (
        name === "Screenshot" &&
        isProject(project) &&
        /^evidence\/[a-z0-9][a-z0-9_-]*\.(png|jpe?g|webp)$/i.test(value)
      ) {
        return (
          <a
            key={line}
            className="underline"
            href={`${TRACKER_PUBLIC_URL}/files/${project}/${value}`}
            rel="noreferrer"
            target="_blank"
          >
            <T>Screenshot</T>
          </a>
        );
      }
      return null;
    })
    .filter(Boolean);
  return entries.length ? (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="w-full text-muted-foreground">
        <T>Agent report</T>
      </span>
      {entries}
    </div>
  ) : null;
}

export function ReviewRequest({
  cardKey,
  version,
  hash,
  send,
  disabled,
}: {
  cardKey: string;
  version: string;
  hash: string | undefined;
  send: (text: string) => Promise<void>;
  disabled: boolean;
}) {
  const [status, setStatus] = useState<"idle" | "busy" | "sent" | "failed">("idle");
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(cardKey) ||
    !/^[-\w:.]*$/.test(version) ||
    !hash ||
    !/^[a-f0-9]{64}$/.test(hash)
  )
    return null;
  const request = async () => {
    setStatus("busy");
    try {
      await send(
        `[Independent review requested] ${JSON.stringify({ cardKey, version, hash })}\nRe-read this domain's open card and match its version and fingerprint. Stop on any mismatch. Arrange an independent read-only review under existing permissions and stops. Report findings here without answering or applying the decision.`,
      );
      setStatus("sent");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <div className="mt-2">
      <Button
        size="sm"
        className="min-h-11 sm:min-h-0"
        variant="outline"
        disabled={disabled || status === "busy" || status === "sent"}
        onClick={() => void request()}
      >
        {status === "sent" ? <T>Review requested</T> : <T>Request independent review</T>}
      </Button>
      {status === "failed" ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          <T>Could not send the request. Check the domain owner and try again.</T>
        </p>
      ) : null}
    </div>
  );
}
