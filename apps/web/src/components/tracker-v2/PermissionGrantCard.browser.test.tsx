import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { PermissionGrantCard, type PermissionGrantCardSubject } from "./PermissionGrantCard";

const environmentId = EnvironmentId.make("env-1");
const steps = [
  "Archive and delete 2 folders",
  "1. borg-archive-then-delete /var/lib/hwc/recovery/stale-a",
  "2. borg-archive-then-delete /var/lib/hwc/recovery/stale-b",
].join("\n");

const pendingGrant = (
  overrides: Partial<PermissionGrantCardSubject>,
): PermissionGrantCardSubject => ({
  id: "pg_plan_1",
  enforcer: "operator-exec",
  action: "borg-archive-then-delete",
  resource: "plan/0123456789abcdef01234567/2-steps/2x-borg-archive-then-delete",
  scopeHash: "scope-plan-1",
  reason: steps,
  status: "pending",
  ttlSeconds: 900,
  maxUses: 1,
  ...overrides,
});

it.each([
  ["operator-exec", "borg-archive-then-delete", pendingGrant({}).resource],
  ["firestore-broker", "delete,write", "plan/0123456789abcdef0123456789abcdef/2-docs/a/1+b/2"],
])("shows %s plan steps expanded as verified, not as an untrusted reason", async (...scope) => {
  const [enforcer, action, resource] = scope;
  await using screen = await render(
    <PermissionGrantCard
      environmentId={environmentId}
      pollOnMount={false}
      grant={pendingGrant({ enforcer, action, resource })}
    />,
  );

  const plan = screen.container.querySelector<HTMLElement>("[data-grant-verified-plan]");
  expect(plan).not.toBeNull();
  expect(plan?.closest("details")).toBeNull();
  expect(plan?.textContent).toContain(`Plan steps (verified by ${enforcer})`);
  await expect.element(screen.getByText(/2\. borg-archive-then-delete/)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Agent reason (untrusted)");
});

it("keeps a reason that no enforcer checks collapsed as untrusted", async () => {
  await using screen = await render(
    <PermissionGrantCard
      environmentId={environmentId}
      pollOnMount={false}
      grant={pendingGrant({
        enforcer: "firestore-broker",
        action: "write",
        resource: "projects/jt-supercharged-db/databases/(default)/documents/orders/1",
        reason: "Need one write to verify permission flow.",
      })}
    />,
  );

  expect(screen.container.querySelector("[data-grant-verified-plan]")).toBeNull();
  const details = screen.container.querySelector("details");
  expect(details?.open).toBe(false);
  expect(details?.querySelector("summary")?.textContent).toBe("Agent reason (untrusted)");
});

it.each(["denied", "revoked", "expired"] as const)(
  "shrinks a %s request to one line with nothing to press",
  async (status) => {
    await using screen = await render(
      <PermissionGrantCard
        environmentId={environmentId}
        pollOnMount={false}
        grant={pendingGrant({ status })}
      />,
    );
    const card = screen.container.querySelector<HTMLElement>(`[data-grant-status="${status}"]`);
    expect(card?.tagName).toBe("P");
    expect(card?.textContent).toContain("operator-exec · borg-archive-then-delete");
    expect(screen.container.querySelector("button")).toBeNull();
  },
);
