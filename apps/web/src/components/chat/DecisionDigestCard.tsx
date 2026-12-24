import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

export function DecisionDigestCard({
  item,
}: {
  item: Extract<OrchestrationV2TurnItem, { type: "decision_digest" }>;
}) {
  return (
    <section data-v2-item-type={item.type} className="space-y-2 border border-border p-3 text-sm">
      <h3 className="font-semibold">{item.digest.title}</h3>
      {item.digest.decisions.map((decision) => {
        const answer = item.answers.find((entry) => entry.key === decision.key);
        const label =
          answer?.label ?? decision.options.find((option) => option.id === answer?.optionId)?.label;
        return (
          <div key={decision.key}>
            <p>{decision.title}</p>
            <p className="text-muted-foreground">{decision.question}</p>
            {answer ? <p>{[label, answer.comment].filter(Boolean).join(" · ")}</p> : null}
          </div>
        );
      })}
      {item.digest.waits.map((wait, index) => (
        <p key={wait.key ?? index}>{wait.text}</p>
      ))}
    </section>
  );
}
