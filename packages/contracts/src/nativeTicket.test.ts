import { describe, expect, it } from "@effect/vitest";

import {
  isNativeTicketId,
  isNativeTicketLink,
  nativeTicketIdFromUrl,
  nativeTicketUrl,
} from "./issue.ts";

describe("Tracker ticket links (infra-269)", () => {
  it("recognizes the hub's ticket ids and nothing else", () => {
    for (const id of ["infra-269", "workbench-27", "datax-35", "sr-gauntlet-4"]) {
      expect(isNativeTicketId(id)).toBe(true);
    }
    for (const id of ["7", "ENG-12", "infra-0", "infra-", "-269", "infra_269", "infra-269x"]) {
      expect(isNativeTicketId(id)).toBe(false);
    }
  });

  it("round-trips a ticket through its hub page URL and ignores other URLs", () => {
    expect(nativeTicketUrl("infra-269")).toBe(
      "https://projects.hwc.iheartwoodcraft.com/t/infra-269",
    );
    expect(nativeTicketIdFromUrl(nativeTicketUrl("infra-269"))).toBe("infra-269");
    expect(nativeTicketIdFromUrl("https://projects.hwc.iheartwoodcraft.com/t/infra-269/")).toBe(
      "infra-269",
    );
    for (const url of [
      "http://projects.hwc.iheartwoodcraft.com/t/infra-269",
      "https://example.com/t/infra-269",
      "https://projects.hwc.iheartwoodcraft.com/p/infra-269",
      "https://projects.hwc.iheartwoodcraft.com/t/ENG-1",
      "https://github.com/eriqueo/t3code/issues/7",
      "not a url",
    ]) {
      expect(nativeTicketIdFromUrl(url)).toBeNull();
    }
  });

  it("tells a Tracker ticket link from a provider's", () => {
    expect(isNativeTicketLink({ tracker: "tracker" as never })).toBe(true);
    expect(isNativeTicketLink({ tracker: "github" as never })).toBe(false);
  });
});
