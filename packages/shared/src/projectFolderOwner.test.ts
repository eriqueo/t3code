import { describe, expect, it } from "vite-plus/test";

import { projectsTrackingFolder, projectToReopen } from "./projectFolderOwner.ts";

const project = (id: string, tracked: ReadonlyArray<string>, archivedAt: string | null = null) => ({
  id,
  workspaceRoot: `/projects/${id}`,
  archivedAt,
  trackedFolders: tracked.map((path) => ({ path })),
});
const ids = (projects: ReturnType<typeof projectsTrackingFolder<ReturnType<typeof project>>>) =>
  projects.map((owner) => [owner.project.id, owner.trackedPath]);

describe("projectsTrackingFolder", () => {
  const infra = project("infra", ["/apps/tracker", "/home/.nixos"]);
  it.each([
    ["the tracked folder", [infra], "/home/.nixos", [["infra", "/home/.nixos"]]],
    ["a folder inside it", [infra], "/home/.nixos/machines", []],
    ["a sibling with the same prefix", [infra], "/home/.nixos-worktrees", []],
    ["a folder around it", [infra], "/apps", []],
    ["an archived project", [project("old", ["/home/.nixos"], "2026-01-01")], "/home/.nixos", []],
    [
      "one of two, where the other tracks a folder around it",
      [project("apps", ["/apps"]), infra],
      "/apps/tracker",
      [["infra", "/apps/tracker"]],
    ],
    [
      "two that track the same folder",
      [infra, project("home", ["/home/.nixos/"])],
      "/home/.nixos",
      [
        ["infra", "/home/.nixos"],
        ["home", "/home/.nixos/"],
      ],
    ],
  ])("%s", (_name, projects, folder, expected) => {
    expect(ids(projectsTrackingFolder(projects, folder))).toEqual(expected);
  });

  it("compares resolved paths and returns the path as tracked", () => {
    const real = (path: string) => path.replace(/^\/home\//, "/mnt/home/");
    expect(ids(projectsTrackingFolder([infra], "/mnt/home/.nixos", real))).toEqual([
      ["infra", "/home/.nixos"],
    ]);
  });
});

describe("projectToReopen", () => {
  const old = { ...project("old", [], "2026-01-01"), workspaceRoot: "/home/.nixos" };
  const infra = project("infra", ["/home/.nixos"]);
  it("opens the live owner of an archived project's folder", () => {
    expect(projectToReopen([old, infra], old)).toBe(infra);
  });
  it("keeps an unowned archived project and a live one", () => {
    expect(projectToReopen([old], old)).toBe(old);
    const live = { ...old, archivedAt: null };
    expect(projectToReopen([live, infra], live)).toBe(live);
  });
});
