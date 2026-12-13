import type { TrackerDomainPulse, TrackerPulsePanel } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Input } from "../ui/input";

function DomainView({
  pulse,
  panel,
}: {
  pulse: TrackerDomainPulse;
  panel: typeof TrackerPulsePanel.Type;
}) {
  const gt = useGT();
  const [query, setQuery] = useState(panel.filter);
  const tickets = panel.source === "tickets";
  const rows = tickets
    ? (pulse.tickets ?? []).map((t) => [t.id, t.title, t.status, t.owner ?? ""] as const)
    : panel.source === "projects"
      ? pulse.digest.activeProjects.map((p) => [p.project, p.title, p.state, p.summary] as const)
      : pulse.digest.decisions.map((d) => [d.key, d.title, d.urgency, d.question] as const);
  const matches = rows.filter((row) =>
    row.join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const unavailable = tickets && (pulse.ticketsUnavailable || !pulse.tickets);
  return (
    <details className="rounded-lg border p-3 text-xs">
      <summary className="cursor-pointer wrap-anywhere">
        <span className="font-medium">{panel.title}</span>{" "}
        <Badge variant="outline">
          {tickets ? gt`Tickets` : panel.source === "projects" ? gt`Projects` : gt`Decisions`}
        </Badge>{" "}
        {unavailable ? null : `${matches.length} / ${rows.length}`}
      </summary>
      {unavailable ? (
        <p>
          <T>Tickets unavailable</T>
        </p>
      ) : (
        <>
          {tickets && pulse.ticketsTruncated ? (
            <p>
              <T>Only the first page of tickets is available.</T>
            </p>
          ) : null}
          <Input
            className="my-2"
            type="search"
            aria-label={panel.title}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          {matches.length ? (
            <ul className="max-h-72 divide-y overflow-auto">
              {matches.map(([id, title, state, detail]) => (
                <li className="py-2 wrap-anywhere" key={id}>
                  <Badge variant="secondary">{state}</Badge> {title}
                  <div className="text-muted-foreground">
                    {id} {detail}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              <T>No matching rows</T>
            </p>
          )}
        </>
      )}
    </details>
  );
}

export function PulseInsights({ pulse }: { pulse: TrackerDomainPulse }) {
  const gt = useGT();
  const { panels, outcomes, insightsIncomplete } = pulse.digest;
  if (!panels?.length && !outcomes?.length && !insightsIncomplete) return null;
  return (
    <div className="mt-3 space-y-2">
      {insightsIncomplete ? (
        <p className="text-xs text-warning-foreground">
          <T>Some dashboard or cost data could not be shown.</T>
        </p>
      ) : null}
      {panels?.map((panel, i) => (
        <DomainView key={JSON.stringify([pulse.domain, i, panel])} pulse={pulse} panel={panel} />
      ))}
      {outcomes?.length ? (
        <details className="rounded-lg border p-3 text-xs">
          <summary className="cursor-pointer">
            <span className="font-medium">
              <T>Outcome costs</T>
            </span>{" "}
            <Badge variant="outline">
              <T>Agent report</T>
            </Badge>
          </summary>
          <ul className="divide-y">
            {outcomes.map((item, i) => (
              <li
                key={JSON.stringify([item.project, item.date, i])}
                className="space-y-1 py-2 wrap-anywhere"
              >
                <div className="flex flex-wrap justify-between gap-1">
                  <span>{item.label}</span>
                  <Badge variant={item.partial || item.usd === null ? "warning" : "outline"}>
                    {item.usd === null
                      ? gt`Cost unknown`
                      : new Intl.NumberFormat(undefined, {
                          style: "currency",
                          currency: "USD",
                          maximumFractionDigits: 4,
                        }).format(item.usd)}
                    {item.partial && item.usd !== null ? gt` (partial)` : null}
                  </Badge>
                </div>
                <div>{gt`${{ runs: item.runs }} runs · ${{ retries: item.retries }} retries · ${{ delegates: item.delegates }} delegates · ${{ tokens: item.tokens }} tokens`}</div>
                <div className="text-muted-foreground">
                  {item.project} · {item.date}
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
