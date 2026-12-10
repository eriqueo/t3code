import { describe, expect, it } from "vite-plus/test";

import {
  frozenReason,
  leadSentences,
  plainHeadline,
  stepsWithoutCommand,
} from "./pulseReadability";

describe("plainHeadline", () => {
  it("keeps a plain one-liner as is", () => {
    expect(plainHeadline("Approve restart")).toEqual({
      headline: "Approve restart",
      shortened: false,
    });
  });

  it("cuts at shell text and at the first sentence", () => {
    const command = "d=$(mktemp -d) && hwc-tracker file fetch x --out $d";
    expect(plainHeadline(`Send the emails. Fetch them with ${command} first.`, command)).toEqual({
      headline: "Send the emails",
      shortened: true,
    });
    expect(plainHeadline("Rotate the key: run sudo systemctl restart x").headline).toBe(
      "Rotate the key",
    );
    expect(plainHeadline("Then d=$(mktemp -d) && cat $d").headline).toBe("Then");
  });

  it("names the action when only shell is left", () => {
    expect(plainHeadline("d=$(mktemp -d) && ls", "d=$(mktemp -d) && ls").headline).toBe(
      "Run a command",
    );
  });

  it("keeps dates, ratios and hyphenated words", () => {
    expect(plainHeadline("Ship the follow-up on 12/10 at a 2:1 ratio").headline).toBe(
      "Ship the follow-up on 12/10 at a 2:1 ratio",
    );
    expect(plainHeadline("Re-run the read-only check").headline).toBe("Re-run the read-only check");
  });

  it("cuts long text at a word", () => {
    const long = `Review ${"the quarterly vendor contract ".repeat(8)}`;
    const { headline, shortened } = plainHeadline(long);
    expect(headline.length).toBeLessThanOrEqual(111);
    expect(headline.endsWith("…")).toBe(true);
    expect(shortened).toBe(true);
  });
});

describe("leadSentences", () => {
  it("keeps two sentences and leaves the rest", () => {
    expect(leadSentences("One. Two. Three and more.")).toEqual({
      lead: "One. Two.",
      rest: "Three and more.",
    });
  });
});

describe("stepsWithoutCommand", () => {
  it("drops steps that restate the command or a fragment of it", () => {
    const command = "d=$(mktemp -d) && hwc-tracker file fetch x --out $d";
    expect(
      stepsWithoutCommand(
        [`Run ${command}`, "hwc-tracker file fetch x --out $d", "Open the file", "ls"],
        command,
      ),
    ).toEqual(["Open the file", "ls"]);
  });
});

describe("frozenReason", () => {
  it("prefers approval, then input", () => {
    expect(frozenReason({ hasPendingApprovals: true, hasPendingUserInput: true })).toBe("approval");
    expect(frozenReason({ hasPendingApprovals: false, hasPendingUserInput: true })).toBe("input");
    expect(
      frozenReason({
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingSubagentRequest: "approval",
      }),
    ).toBe("approval");
    expect(frozenReason({ hasPendingApprovals: false, hasPendingUserInput: false })).toBeNull();
  });
});
