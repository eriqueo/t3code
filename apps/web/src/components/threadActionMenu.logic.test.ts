import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  const ids = (state: ThreadActionMenuState) =>
    buildThreadActionMenuItems(state).map((item) => item.id);
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("preserves local actions and restores mutations after a grant", () => {
    const denied = buildThreadActionMenuItems({ ...baseState, canOperate: false, branch: "main" });
    expect(denied.filter((item) => !item.disabled).map((item) => item.id)).toEqual([
      "new-thread-on-branch",
      "mark-unread",
      "copy",
      "project-settings",
    ]);
    const allowed = buildThreadActionMenuItems({ ...baseState, canOperate: true });
    expect(allowed.every((item) => !item.disabled)).toBe(true);
  });

  it("hides lifecycle items when the environment lacks the capabilities", () => {
    expect(
      ids({
        ...baseState,
        supports: {
          settlement: false,
          autoSettleOptOut: false,
          snooze: false,
          pinning: false,
          titleRegeneration: false,
        },
      }),
    ).toEqual(["rename", "mark-unread", "copy", "project-settings", "archive", "delete"]);
  });

  it("moves a conversation to any tracker subdomain, and removes only a placement", () => {
    const catalogue = [
      {
        id: "datax",
        label: "DataX",
        subdomains: [
          { id: "support", label: "Support" },
          { id: "development", label: "Development" },
        ],
      },
      { id: "home", label: "Home", subdomains: [{ id: "kitchen", label: "Kitchen" }] },
    ];
    const moveTo = (placed: boolean) =>
      buildThreadActionMenuItems({
        ...baseState,
        placement: { catalogue, current: { domain: "datax", subdomain: "support" }, placed },
      }).find((item) => item.id === "place");
    const placed = moveTo(true);
    expect(placed?.children?.map((item) => item.id)).toEqual([
      "place:domain:datax",
      "place:domain:home",
      "place:clear",
    ]);
    expect(
      placed?.children?.[0]?.children?.map((item) => [item.id, item.disabled ?? false]),
    ).toEqual([
      ["place:set:datax/support", true],
      ["place:set:datax/development", false],
      ["place:new:datax", false],
    ]);
    // A work item always keeps a subdomain, so its conversation cannot be removed.
    expect(moveTo(false)?.children?.map((item) => item.id)).not.toContain("place:clear");
    expect(
      buildThreadActionMenuItems({ ...baseState, placement: null }).map((i) => i.id),
    ).not.toContain("place");
  });

  it("groups project settings with utility actions before archive", () => {
    const items = buildThreadActionMenuItems(baseState);
    const copyIndex = items.findIndex((item) => item.id === "copy");
    expect(items[copyIndex + 1]).toMatchObject({
      id: "project-settings",
      label: "Project settings",
      icon: "settings",
    });
    expect(items[copyIndex + 2]?.id).toBe("archive");
  });

  it("leaves project filters in the project controls on both surfaces", () => {
    expect(ids(baseState)).not.toContain("filter-by-project");
    const sidebar = buildSidebarThreadMenuItems({ ...baseState, confirmsDelete: true });
    expect(sidebar.map((item) => item.id)).not.toContain("filter-by-project");
  });

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });

  it("includes domain Move to placement items in the sidebar menu without icons", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      confirmsDelete: true,
      placement: {
        catalogue: [{ id: "infra", label: "Infra", subdomains: [{ id: "ops", label: "Ops" }] }],
        current: null,
        placed: false,
      },
    });
    const place = items.find((item) => item.id === "place");
    expect(place).toBeDefined();
    expect(place?.icon).toBeUndefined();
    expect(place?.children?.map((item) => item.id)).toEqual(["place:domain:infra"]);
    expect(place?.children?.[0]?.children?.map((item) => item.id)).toEqual([
      "place:set:infra/ops",
      "place:new:infra",
    ]);
  });
});
