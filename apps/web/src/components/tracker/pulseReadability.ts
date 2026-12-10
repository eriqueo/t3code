/**
 * Plain-English helpers for Pulse cards: the ID badge Eric is told to answer ("C1 · Decision"),
 * a short headline with shell commands kept out of it, and step lists that do not repeat the
 * command already shown in its copy box.
 */

export type PulseCardKind = "choice" | "question" | "hub";

/** The kind word beside a card's ID. */
export function cardKindWord(kind: PulseCardKind): "Decision" | "Question" {
  return kind === "question" ? "Question" : "Decision";
}

/** Longest headline before it is cut at a word boundary. */
const HEADLINE_MAX = 110;

// Fragments that only appear in shell text: substitutions, chaining, pipes, redirects,
// assignments, temp-dir idioms and CLI flags.
const SHELL_START =
  /(\$\(|`|\s&&\s|\s\|\|?\s|\s>{1,2}\s|(?:^|\s)[A-Za-z_][A-Za-z0-9_]*=\S|\bmktemp\b|(?:^|\s)--?[a-z][\w-]*(?:\s|=|$)|(?:^|\s)(?:sudo|cd|cat|curl|git|hwc-tracker|nix|systemctl|ssh)\s)/;

export interface PlainHeadline {
  /** One short line, plain words only. */
  readonly headline: string;
  /** True when the headline left text out; the full text then belongs under Details. */
  readonly shortened: boolean;
}

/**
 * The first plain sentence of `text`, with any copy of `command` and anything that reads as
 * shell removed, cut to {@link HEADLINE_MAX} characters.
 */
export function plainHeadline(text: string, command?: string): PlainHeadline {
  const original = text.trim();
  let rest = original;
  const exact = command?.trim();
  if (exact) rest = rest.split(exact).join(" ");
  const shell = SHELL_START.exec(rest);
  if (shell !== null) rest = rest.slice(0, shell.index);
  // First sentence only: a period, colon, semicolon or line break ends it.
  const sentence = /^(.+?)(?:[.;:](?:\s|$)|\n)/s.exec(rest);
  if (sentence !== null) rest = sentence[1]!;
  rest = rest
    .replace(/\s+/g, " ")
    .replace(/[\s,(–—-]+$/u, "")
    .trim();
  if (rest.length > HEADLINE_MAX) {
    const cut = rest.slice(0, HEADLINE_MAX);
    const space = cut.lastIndexOf(" ");
    rest = `${(space > 40 ? cut.slice(0, space) : cut).replace(/[\s,]+$/, "")}…`;
  }
  if (rest.length < 3) {
    // Nothing plain survived: name the action instead of showing shell as a title.
    rest = command ? "Run a command" : original.slice(0, HEADLINE_MAX);
  }
  const normalized = original.replace(/\s+/g, " ").replace(/[.\s]+$/, "");
  return { headline: rest, shortened: rest !== normalized };
}

/** The first one or two sentences of a body, and what is left for Details. */
export function leadSentences(
  text: string,
  maxSentences = 2,
  maxChars = 240,
): { readonly lead: string; readonly rest: string } {
  const trimmed = text.trim();
  const parts = trimmed.match(/[^.!?\n]+(?:[.!?]+(?=\s|$)|\n|$)/g) ?? [trimmed];
  let lead = "";
  let used = 0;
  for (const part of parts) {
    const next = `${lead}${part}`;
    if (used >= maxSentences || (lead !== "" && next.trim().length > maxChars)) break;
    lead = next;
    used += 1;
  }
  lead = lead.trim();
  if (lead.length > maxChars) {
    const cut = lead.slice(0, maxChars);
    const space = cut.lastIndexOf(" ");
    lead = `${space > 40 ? cut.slice(0, space) : cut}…`;
  }
  const rest = trimmed.startsWith(lead) ? trimmed.slice(lead.length).trim() : trimmed;
  return { lead, rest: lead.endsWith("…") ? trimmed : rest };
}

/** Steps without the ones that only restate the command shown in the copy box. */
export function stepsWithoutCommand(
  steps: ReadonlyArray<string> | undefined,
  command: string | undefined,
): ReadonlyArray<string> {
  if (steps === undefined) return [];
  const exact = command?.trim();
  if (!exact) return steps;
  return steps.filter((step) => {
    const trimmed = step.trim();
    if (trimmed.includes(exact)) return false;
    // A step that is itself just a fragment of the command ("hwc-tracker file fetch …").
    const bare = trimmed.replace(/^`|`$/g, "").replace(/^(run|paste|copy)\s*:?\s*/i, "");
    return !(bare.length > 12 && exact.includes(bare));
  });
}

/** What a conversation in the domain is stuck on, if anything. */
export type FrozenReason = "approval" | "input";

export function frozenReason(shell: {
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: string | null | undefined;
}): FrozenReason | null {
  if (shell.hasPendingApprovals || shell.pendingSubagentRequest === "approval") return "approval";
  if (shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input") return "input";
  return null;
}
