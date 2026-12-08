import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  isDomainPulseDecisionDigest,
  isEmptyAmbientDecisionDigest,
} from "@t3tools/client-runtime/user-message";
import {
  isActionableDecisionDigestWait,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OrchestrationV2Command,
  type OrchestrationV2DecisionDigestWaitActionKind,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import {
  submitTrackerDigestBatch,
  withTrackerProxyRequest,
} from "@t3tools/shared/trackerHubProtocol";
import { fetch as nativeFetch } from "expo/fetch";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import type { ThreadFeedEntry } from "../../lib/threadActivity";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

type DigestItem = Extract<OrchestrationV2TurnItem, { readonly type: "decision_digest" }>;
type SubmitDigest = Extract<OrchestrationV2Command, { type: "thread.decisionDigest.submit" }>;
type Answer = SubmitDigest["answers"][number];
type WaitAction = SubmitDigest["waitActions"][number];

type Draft = {
  readonly choice?: string;
  readonly comment?: string;
};

async function submitDigestToHost(
  httpBaseUrl: string | undefined,
  item: DigestItem,
  submission: Pick<SubmitDigest, "answers" | "waitActions">,
) {
  if (httpBaseUrl === undefined) return undefined;
  const host = new URL(httpBaseUrl);
  return withTrackerProxyRequest(
    () =>
      submitTrackerDigestBatch(
        item,
        submission,
        { origin: host.origin, fetch: nativeFetch },
        (data) => digestStringAsync(CryptoDigestAlgorithm.SHA256, data),
      ),
    host.protocol,
  );
}

export function renderDecisionDigestFeedRow(
  entry: Extract<ThreadFeedEntry, { type: "activity-group" }>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  const projected = entry.activities[0]?.projectedItem;
  const item = projected?.item;
  if (
    entry.activities.length !== 1 ||
    item?.type !== "decision_digest" ||
    item.digestStatus !== "current" ||
    isDomainPulseDecisionDigest(item) ||
    isEmptyAmbientDecisionDigest(item)
  ) {
    return null;
  }
  return (
    <DecisionDigestCard
      key={item.id}
      environmentId={environmentId}
      item={item}
      readOnly={projected?.visibility !== "local" || item.threadId !== threadId}
    />
  );
}

function DecisionDigestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: DigestItem;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const { environmentId, item } = props;
  const { digest } = item;
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : undefined;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const submitDigest = useAtomCommand(
    threadEnvironment.submitDecisionDigest,
    "submit decision digest",
  );
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [waitDrafts, setWaitDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [unackKeys, setUnackKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const [showExternal, setShowExternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const canAnswer = canOperate && !props.readOnly;
  const answered = new Map(item.answers.map((answer) => [answer.key, answer]));
  const actedOn = new Map(item.waitActions.map((action) => [action.key, action]));
  const ericWaits = digest.waits.filter((wait) => wait.on === "eric");
  const externalWaits = digest.waits.filter((wait) => wait.on === "external");
  const acknowledgedWaits = digest.acknowledgedWaits ?? [];
  const displayWaits = new Map(ericWaits.map((wait) => [JSON.stringify(wait), wait]));
  const actionableWaits = new Map<string, (typeof digest.waits)[number]>();
  for (const wait of displayWaits.values()) {
    if (isActionableDecisionDigestWait(wait) && !actionableWaits.has(wait.key)) {
      actionableWaits.set(wait.key, wait);
    }
  }
  const actionableAcknowledged = new Map<string, (typeof acknowledgedWaits)[number]>();
  for (const wait of acknowledgedWaits) {
    if (isActionableDecisionDigestWait(wait) && !actionableAcknowledged.has(wait.key)) {
      actionableAcknowledged.set(wait.key, wait);
    }
  }
  const answers = digest.decisions.flatMap<Answer>((decision) => {
    const draft = drafts[decision.key];
    if (!draft || answered.has(decision.key)) return [];
    const comment = draft.comment?.trim();
    const optionId = draft.choice;
    if (
      decision.kind === "choice" &&
      optionId &&
      decision.options.some((option) => option.id === optionId)
    ) {
      return [{ key: decision.key, optionId, ...(comment ? { comment } : {}) }];
    }
    if ((decision.kind === "question" || decision.kind === "choice") && comment) {
      return [{ key: decision.key, comment }];
    }
    return [];
  });
  const openWaitActions = [...actionableWaits.keys()].flatMap<WaitAction>((key) => {
    if (actedOn.has(key)) return [];
    const draft = waitDrafts[key];
    const comment = draft?.comment?.trim();
    const action = draft?.choice;
    if (action === "acknowledge") return [{ key, action }];
    if (action !== "done" && (action !== "reply" || !comment)) return [];
    return [{ key, action, ...(comment ? { comment } : {}) }];
  });
  const unackWaitActions = [...actionableAcknowledged.keys()].flatMap<WaitAction>((key) =>
    !actedOn.has(key) && unackKeys.has(key) ? [{ key, action: "unacknowledge" }] : [],
  );
  const waitActions = [...openWaitActions, ...unackWaitActions];
  const hasSubmission = answers.length + waitActions.length > 0;

  const toggleUnack = (key: string) =>
    setUnackKeys((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const submit = async () => {
    if (!canAnswer || !hasSubmission || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const input = {
      threadId: item.threadId,
      itemId: item.id,
      answers,
      waitActions,
      projectActions: [],
    };
    const showSubmitError = (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : gt("Could not submit your answers."));
    const result = await submitDigestToHost(httpBaseUrl, item, input)
      .then((saved) =>
        submitDigest({
          environmentId,
          input: saved === true ? { ...input, trackerWrite: "client-confirmed" } : input,
        }),
      )
      .catch((failure: unknown) => {
        showSubmitError(failure);
        return undefined;
      });
    inFlight.current = false;
    setBusy(false);
    if (result === undefined) return;
    if (result._tag === "Success") {
      setDrafts((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => !answers.some((answer) => answer.key === key)),
        ),
      );
      setWaitDrafts((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([key]) => !waitActions.some((action) => action.key === key),
          ),
        ),
      );
      setUnackKeys(new Set());
    } else if (!isAtomCommandInterrupted(result)) {
      showSubmitError(squashAtomCommandFailure(result));
    }
  };
  const openHub = async (url: string) => {
    setError(null);
    if (!/^https?:\/\//i.test(url) || !(await tryOpenWebLink(url))) {
      setError(gt("Could not open the hub."));
    }
  };
  const waitChoices: ReadonlyArray<{
    id: Exclude<OrchestrationV2DecisionDigestWaitActionKind, "unacknowledge">;
    label: string;
  }> = [
    { id: "done", label: gt("Accept") },
    { id: "reply", label: gt("Reply") },
    { id: "acknowledge", label: gt("Acknowledge") },
  ];
  const waitReceiptLabel = (kind: OrchestrationV2DecisionDigestWaitActionKind) => {
    switch (kind) {
      case "done":
        return gt("Sent: Accept", { $context: "a wait acceptance sent to the orchestrator" });
      case "reply":
        return gt("Sent: Reply", { $context: "a wait reply sent to the orchestrator" });
      case "acknowledge":
        return gt("Sent: Acknowledged", { $context: "a wait acknowledgement sent to Tracker" });
      case "unacknowledge":
        return gt("Sent: Unacknowledged", { $context: "a wait unacknowledgement sent to Tracker" });
    }
  };

  return (
    <View className="mb-3 min-w-0 gap-4 rounded-[20px] border border-border bg-card-alt p-4">
      <Text accessibilityRole="header" className="font-t3-bold text-base">
        {digest.title}
      </Text>
      {digest.decisions.map((decision) => {
        const answer = answered.get(decision.key);
        const draft = drafts[decision.key] ?? {};
        const change = (next: Draft) =>
          setDrafts((current) => ({
            ...current,
            [decision.key]: { ...current[decision.key], ...next },
          }));
        const commentLabel =
          decision.kind === "question" ? gt("Your answer") : gt("Comment (optional)");
        return (
          <View key={decision.key} className="gap-2 border-t border-border pt-3">
            <Text className="font-t3-medium">{decision.title}</Text>
            <Text className="text-sm text-foreground-muted">{decision.projectTitle}</Text>
            {decision.question ? <Text>{decision.question}</Text> : null}
            {answer ? (
              <Text>
                {answer.label ?? gt("Answered")}
                {answer.comment ? `\n${answer.comment}` : ""}
              </Text>
            ) : decision.kind === "hub" ? (
              decision.url ? (
                <Button
                  label={gt("Answer on the hub")}
                  onPress={() => void openHub(decision.url!)}
                />
              ) : null
            ) : (
              <>
                {decision.kind === "choice" ? (
                  <View
                    accessibilityRole="radiogroup"
                    accessibilityLabel={decision.title}
                    className="gap-1"
                  >
                    {decision.options.map((option) => (
                      <RadioOption
                        key={option.id}
                        label={option.label}
                        consequence={option.consequence}
                        recommended={option.recommended === true}
                        checked={draft.choice === option.id}
                        disabled={!canAnswer || busy}
                        onPress={() =>
                          change({ choice: draft.choice === option.id ? "" : option.id })
                        }
                      />
                    ))}
                  </View>
                ) : null}
                {canAnswer ? (
                  <TextInput
                    accessibilityLabel={commentLabel}
                    placeholder={commentLabel}
                    value={draft.comment ?? ""}
                    onChangeText={(comment) => change({ comment })}
                    editable={!busy}
                    multiline
                  />
                ) : null}
              </>
            )}
          </View>
        );
      })}
      {[...displayWaits].map(([rowKey, wait]) => {
        const key = wait.key;
        const actionable = key !== undefined && actionableWaits.get(key) === wait;
        const receipt = actionable ? actedOn.get(key) : undefined;
        const draft = actionable ? (waitDrafts[key] ?? {}) : {};
        const change = (next: Draft) => {
          if (key !== undefined) {
            setWaitDrafts((current) => ({ ...current, [key]: { ...current[key], ...next } }));
          }
        };
        const commentLabel = draft.choice === "reply" ? gt("Your reply") : gt("Comment (optional)");
        return (
          <View key={rowKey} className="gap-2 border-t border-border pt-3">
            {wait.projectTitle ? <Text className="font-t3-medium">{wait.projectTitle}</Text> : null}
            <Text>{wait.text}</Text>
            {receipt ? (
              <Text>
                {waitReceiptLabel(receipt.action)}
                {receipt.comment ? `\n${receipt.comment}` : ""}
              </Text>
            ) : actionable && canAnswer ? (
              <>
                <View accessibilityRole="radiogroup" accessibilityLabel={wait.text}>
                  {waitChoices.map((choice) => (
                    <RadioOption
                      key={choice.id}
                      label={choice.label}
                      checked={draft.choice === choice.id}
                      disabled={busy}
                      onPress={() =>
                        change({ choice: draft.choice === choice.id ? "" : choice.id })
                      }
                    />
                  ))}
                </View>
                {draft.choice === "done" || draft.choice === "reply" ? (
                  <TextInput
                    accessibilityLabel={commentLabel}
                    placeholder={commentLabel}
                    value={draft.comment ?? ""}
                    onChangeText={(comment) => change({ comment })}
                    editable={!busy}
                    multiline
                  />
                ) : null}
              </>
            ) : null}
          </View>
        );
      })}
      {acknowledgedWaits.length > 0 ? (
        <View className="gap-2 border-t border-border pt-3">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showAcknowledged }}
            onPress={() => setShowAcknowledged((current) => !current)}
            className="min-h-11 justify-center"
          >
            <Text className="text-sm text-foreground-muted">
              {gt("{count} acknowledged until due or worse", { count: acknowledgedWaits.length })}
            </Text>
          </Pressable>
          {showAcknowledged
            ? acknowledgedWaits.map((wait, idx) => {
                const key = wait.key;
                const canUnack = key !== undefined && actionableAcknowledged.get(key) === wait;
                const receipt = canUnack ? actedOn.get(key) : undefined;
                const staged = canUnack && receipt === undefined && unackKeys.has(key);
                return (
                  <View key={key ?? `${idx}:${wait.text}`} className="gap-1.5 ps-2">
                    {wait.projectTitle ? (
                      <Text className="font-t3-medium text-sm">{wait.projectTitle}</Text>
                    ) : null}
                    <Text className="text-sm">{wait.text}</Text>
                    {wait.acknowledgedUntil ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt("Until {when}", { when: wait.acknowledgedUntil })}
                      </Text>
                    ) : null}
                    {receipt ? (
                      <Text className="text-sm text-foreground-muted">
                        {waitReceiptLabel(receipt.action)}
                      </Text>
                    ) : canUnack && canAnswer ? (
                      <Button
                        label={staged ? gt("Unacknowledge staged") : gt("Unacknowledge")}
                        disabled={busy}
                        onPress={() => toggleUnack(key)}
                      />
                    ) : null}
                  </View>
                );
              })
            : null}
        </View>
      ) : null}
      {externalWaits.length > 0 ? (
        <View className="gap-2 border-t border-border pt-3">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showExternal }}
            onPress={() => setShowExternal((current) => !current)}
            className="min-h-11 justify-center"
          >
            <Text className="text-sm text-foreground-muted">
              {gt("Waiting on others ({count})", { count: externalWaits.length })}
            </Text>
          </Pressable>
          {showExternal
            ? externalWaits.map((wait, idx) => (
                <View key={wait.key ?? `${idx}:${wait.text}`} className="gap-1 ps-2">
                  {wait.projectTitle ? (
                    <Text className="font-t3-medium text-sm">{wait.projectTitle}</Text>
                  ) : null}
                  <Text className="text-sm text-foreground-muted">{wait.text}</Text>
                </View>
              ))
            : null}
        </View>
      ) : null}
      {error !== null ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
      {canAnswer &&
      (digest.decisions.some(
        (decision) => decision.kind !== "hub" && !answered.has(decision.key),
      ) ||
        [...actionableWaits.keys()].some((key) => !actedOn.has(key)) ||
        unackWaitActions.length > 0) ? (
        <Button
          label={gt("Submit")}
          tone="primary"
          fullWidth
          disabled={!hasSubmission}
          loading={busy}
          onPress={() => void submit()}
        />
      ) : null}
    </View>
  );
}

function RadioOption(props: {
  readonly label: string;
  readonly consequence?: string | undefined;
  readonly recommended?: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityHint={props.recommended ? gt("Recommended") : undefined}
      accessibilityState={{ checked: props.checked, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-11 flex-row items-start gap-2 py-2"
    >
      <View className="mt-0.5 size-5 items-center justify-center rounded-full border border-input-border">
        {props.checked ? <View className="size-3 rounded-full bg-primary" /> : null}
      </View>
      <View className="min-w-0 flex-1">
        <Text className={props.recommended ? "font-t3-bold italic" : undefined}>{props.label}</Text>
        {props.consequence ? (
          <Text className="text-sm text-foreground-muted">{props.consequence}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}
