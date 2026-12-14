import { it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  IsoDateTime,
  type Project,
  type ProjectIconOverride,
  ProjectId,
  type ProjectTrackedFolder,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TrackerDomainProjectSyncMod from "./TrackerDomainProjectSync.ts";
import { TrackerDomainProjectSync, isManagedActiveDomain } from "./TrackerDomainProjectSync.ts";
import * as TrackerHub from "./TrackerHub.ts";
import type { TrackerDomainStructureEntry } from "./TrackerHub.ts";

const NOW = IsoDateTime.make("2026-12-14T12:00:00.000Z");
const HUB = "http://hub.test";

function makeDomain(
  id: string,
  overrides: Partial<TrackerDomainStructureEntry> = {},
): TrackerDomainStructureEntry {
  return {
    id,
    label: id.toUpperCase(),
    builtin: true,
    configured: true,
    retired: false,
    live: 1,
    closed: 0,
    orchestration: "orchestrated",
    icon: null,
    repos: [],
    responsibilities: [],
    ...overrides,
  };
}

interface FakeProjectHarness {
  readonly projects: Map<ProjectId, Project>;
  readonly commandsSeen: Array<string>;
  readonly layer: Layer.Layer<ProjectService.ProjectService>;
}

function makeFakeProjectService(
  options: {
    readonly initial?: ReadonlyArray<Project>;
    readonly conflictOnFirstCreateForRoot?: string;
    readonly conflictProjectId?: ProjectId;
  } = {},
): FakeProjectHarness {
  const projects = new Map<ProjectId, Project>();
  for (const project of options.initial ?? []) {
    projects.set(project.id, project);
  }
  const commandsSeen: Array<string> = [];
  let conflictFired = false;

  const service = ProjectService.ProjectService.of({
    create: (input) =>
      Effect.gen(function* () {
        commandsSeen.push(input.commandId);
        if (
          !conflictFired &&
          options.conflictOnFirstCreateForRoot &&
          options.conflictProjectId &&
          normalizeProjectPathForComparison(input.workspaceRoot) ===
            normalizeProjectPathForComparison(options.conflictOnFirstCreateForRoot)
        ) {
          conflictFired = true;
          return yield* new ProjectService.ProjectConflictError({
            projectId: input.projectId,
            workspaceRoot: input.workspaceRoot,
            conflictingProjectId: options.conflictProjectId,
          });
        }
        const created: Project = {
          id: input.projectId,
          title: input.title,
          workspaceRoot: input.workspaceRoot,
          repositoryIdentity: null,
          projectIcon: input.projectIcon ?? null,
          defaultModelSelection: null,
          scripts: [],
          trackedFolders: input.trackedFolders ?? [],
          archivedAt: null,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        };
        projects.set(created.id, created);
        return created;
      }),
    bootstrap: () => Effect.die("unused"),
    update: (input) =>
      Effect.gen(function* () {
        commandsSeen.push(input.commandId);
        const current = projects.get(input.projectId);
        if (!current) {
          return yield* new ProjectService.ProjectNotFoundError({ projectId: input.projectId });
        }
        const mergedFolders: Array<ProjectTrackedFolder> = [...(current.trackedFolders ?? [])];
        for (const added of input.trackFolders ?? []) {
          if (
            !mergedFolders.some(
              (f) =>
                normalizeProjectPathForComparison(f.path) ===
                normalizeProjectPathForComparison(added.path),
            )
          ) {
            mergedFolders.push(added);
          }
        }
        const archivedAt =
          input.archived === undefined ? current.archivedAt : input.archived ? NOW : null;
        const updated: Project = {
          ...current,
          title: input.title ?? current.title,
          projectIcon: input.projectIcon !== undefined ? input.projectIcon : current.projectIcon,
          archivedAt,
          trackedFolders: input.trackedFolders ?? mergedFolders,
          updatedAt: NOW,
        };
        projects.set(updated.id, updated);
        return updated;
      }),
    finishClone: () => Effect.die("unused"),
    delete: () => Effect.die("unused"),
    getById: (projectId) => Effect.succeed(Option.fromUndefinedOr(projects.get(projectId))),
    getByWorkspaceRoot: (workspaceRoot) => {
      const target = normalizeProjectPathForComparison(workspaceRoot);
      const found = [...projects.values()].find(
        (p) =>
          p.deletedAt === null && normalizeProjectPathForComparison(p.workspaceRoot) === target,
      );
      return Effect.succeed(Option.fromUndefinedOr(found));
    },
    workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
    snapshot: Effect.succeed({
      projects: [...projects.values()],
      updatedAt: NOW,
    }),
    listPage: () => Effect.succeed({ projects: [...projects.values()], nextCursor: null }),
    getShell: () => Effect.succeedNone,
    listShells: () => Effect.succeed([]),
    topologyRevision: Effect.succeed(0),
  });

  return {
    projects,
    commandsSeen,
    layer: Layer.succeed(ProjectService.ProjectService, service),
  };
}

function hubLayerFor(response: Response | null) {
  const client = HttpClient.make((request) =>
    response === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("refused") }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response)),
  );
  return TrackerHub.layerWithHubUrl(HUB).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(Layer.succeed(HostProcess.Hostname, "hwc-work")),
  );
}

const runSync = Effect.fn("TrackerDomainProjectSync.test.runSync")(function* (input: {
  readonly homeDir: string;
  readonly baseDir: string;
  readonly response: Response | null;
  readonly projectHarness: FakeProjectHarness;
}) {
  const envLayer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    ServerConfig.layerTest(input.homeDir, input.baseDir).pipe(Layer.provide(NodeServices.layer)),
    Layer.succeed(HostProcess.HomeDirectory, input.homeDir),
    input.projectHarness.layer,
    hubLayerFor(input.response),
  );
  const syncLayer = TrackerDomainProjectSyncMod.layer.pipe(Layer.provide(envLayer));
  yield* Effect.scoped(
    Effect.gen(function* () {
      const service = yield* TrackerDomainProjectSync;
      yield* service.sync;
    }).pipe(Effect.provide(Layer.mergeAll(envLayer, syncLayer))),
  );
});

describe("TrackerDomainProjectSync", () => {
  it("filters out retired and unconfigured record-only carryover domains", () => {
    expect(isManagedActiveDomain(makeDomain("hwc"))).toBe(true);
    expect(
      isManagedActiveDomain(
        makeDomain("media", {
          builtin: false,
          configured: false,
          retired: true,
          live: 0,
          closed: 2,
        }),
      ),
    ).toBe(false);
    expect(
      isManagedActiveDomain(
        makeDomain("legacy-ghost", {
          builtin: false,
          configured: false,
          retired: false,
          live: 0,
          closed: 3,
          orchestration: null,
        }),
      ),
    ).toBe(false);
    // A newly created label-only domain stays active both at 0 records and after its first record arrives.
    expect(
      isManagedActiveDomain(
        makeDomain("brand-new", {
          builtin: false,
          configured: true,
          retired: false,
          live: 1,
          closed: 0,
          orchestration: null,
        }),
      ),
    ).toBe(true);
  });

  it.effect(
    "syncs active domains, filters missing repos, preserves manual trackedFolders, and archives retired domains",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-home-" });
        const baseDir = path.join(homeDir, ".t3");
        const existingRepo = path.join(homeDir, "600_apps", "hwc-crm");
        const tildeRepo = path.join(homeDir, "600_apps", "hwc-website");
        const manualFolder = path.join(homeDir, "custom-notes");
        yield* fs.makeDirectory(existingRepo, { recursive: true });
        yield* fs.makeDirectory(tildeRepo, { recursive: true });
        yield* fs.makeDirectory(manualFolder, { recursive: true });

        const existingHwcRoot = path.join(baseDir, "projects", "domain-hwc");
        const retiredScoutRoot = path.join(baseDir, "projects", "domain-scout");
        const hwcProjectId = ProjectId.make("proj-hwc");
        const scoutProjectId = ProjectId.make("proj-scout");
        const projectHarness = makeFakeProjectService({
          initial: [
            {
              id: hwcProjectId,
              title: "Old HWC Title",
              workspaceRoot: existingHwcRoot,
              repositoryIdentity: null,
              projectIcon: { kind: "lucide", name: "folder", color: "gray" },
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [{ path: manualFolder, name: "custom-notes" }],
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
              deletedAt: null,
            },
            {
              id: scoutProjectId,
              title: "Scout",
              workspaceRoot: retiredScoutRoot,
              repositoryIdentity: null,
              projectIcon: null,
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [],
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
              deletedAt: null,
            },
          ],
        });

        yield* runSync({
          homeDir,
          baseDir,
          projectHarness,
          response: Response.json({
            revision: "structure-v1:test",
            domains: [
              makeDomain("hwc", {
                label: "HWC",
                icon: { name: "building-2", color: "orange" },
                repos: [
                  "600_apps/hwc-crm",
                  "~/600_apps/hwc-website",
                  "600_apps/missing-on-this-host",
                ],
              }),
              makeDomain("infra", {
                label: "Infra",
                icon: { name: "server", color: "violet" },
                repos: [],
              }),
              makeDomain("scout", { builtin: false, retired: true, live: 0, closed: 10 }),
            ],
          }),
        });

        const hwc = projectHarness.projects.get(hwcProjectId);
        expect(hwc?.title).toBe("HWC");
        expect(hwc?.projectIcon).toEqual({
          kind: "lucide",
          name: "building-2",
          color: "orange",
        } satisfies ProjectIconOverride);
        expect(hwc?.trackedFolders?.map((f) => f.path)).toEqual([
          manualFolder,
          existingRepo,
          tildeRepo,
        ]);

        const infra = [...projectHarness.projects.values()].find(
          (p) => p.workspaceRoot === path.join(baseDir, "projects", "domain-infra"),
        );
        expect(infra?.title).toBe("Infra");
        expect(yield* fs.exists(path.join(baseDir, "projects", "domain-infra"))).toBe(true);

        const scout = projectHarness.projects.get(scoutProjectId);
        expect(scout?.archivedAt).not.toBeNull();
        // Every mutation uses a distinct fresh CommandId.
        expect(new Set(projectHarness.commandsSeen).size).toBe(projectHarness.commandsSeen.length);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("adopts ProjectConflictError and un-archives the conflicting project", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-conflict-" });
      const baseDir = path.join(homeDir, ".t3");
      const raceRoot = path.join(baseDir, "projects", "domain-datax");
      const winnerId = ProjectId.make("proj-race-winner");

      const projectHarness = makeFakeProjectService({
        conflictOnFirstCreateForRoot: raceRoot,
        conflictProjectId: winnerId,
      });
      // Simulate a concurrent writer having created an archived project at raceRoot after snapshot.
      projectHarness.projects.set(winnerId, {
        id: winnerId,
        title: "datax",
        workspaceRoot: "/other-temporarily-hidden",
        repositoryIdentity: null,
        projectIcon: null,
        defaultModelSelection: null,
        scripts: [],
        trackedFolders: [],
        archivedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      });

      yield* runSync({
        homeDir,
        baseDir,
        projectHarness,
        response: Response.json({
          revision: "structure-v1:race",
          domains: [makeDomain("datax", { label: "DataX" })],
        }),
      });

      const winner = projectHarness.projects.get(winnerId);
      expect(winner?.title).toBe("DataX");
      expect(winner?.archivedAt).toBeNull();
      expect(winner?.projectIcon).toEqual({ kind: "lucide", name: "database", color: "blue" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves existing projects untouched when Tracker hub is unreachable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-offline-" });
      const baseDir = path.join(homeDir, ".t3");
      const infraId = ProjectId.make("proj-infra");

      const projectHarness = makeFakeProjectService({
        initial: [
          {
            id: infraId,
            title: "Infra",
            workspaceRoot: path.join(baseDir, "projects", "domain-infra"),
            repositoryIdentity: null,
            projectIcon: null,
            defaultModelSelection: null,
            scripts: [],
            trackedFolders: [],
            archivedAt: null,
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
          },
        ],
      });

      yield* runSync({
        homeDir,
        baseDir,
        projectHarness,
        response: null,
      });

      expect(projectHarness.projects.get(infraId)?.archivedAt).toBeNull();
      expect(projectHarness.commandsSeen).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects malformed structure payloads without archiving existing domain projects and removes moved charter repos",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-malformed-" });
        const baseDir = path.join(homeDir, ".t3");
        const movedRepo = path.join(homeDir, "600_apps", "hwc-crm");
        const manualFolder = path.join(homeDir, "my-scratch");
        yield* fs.makeDirectory(movedRepo, { recursive: true });
        yield* fs.makeDirectory(manualFolder, { recursive: true });

        const workbenchId = ProjectId.make("proj-wb");
        const hwcId = ProjectId.make("proj-hwc");
        const projectHarness = makeFakeProjectService({
          initial: [
            {
              id: workbenchId,
              title: "Workbench",
              workspaceRoot: path.join(baseDir, "projects", "domain-workbench"),
              repositoryIdentity: null,
              projectIcon: { kind: "lucide", name: "hammer", color: "amber" },
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [
                { path: movedRepo, name: "hwc-crm" },
                { path: manualFolder, name: "my-scratch" },
              ],
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
              deletedAt: null,
            },
            {
              id: hwcId,
              title: "HWC",
              workspaceRoot: path.join(baseDir, "projects", "domain-hwc"),
              repositoryIdentity: null,
              projectIcon: { kind: "lucide", name: "building-2", color: "orange" },
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [],
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
              deletedAt: null,
            },
          ],
        });

        // Malformed payload (entry missing id) must fail sync and leave all projects untouched.
        yield* runSync({
          homeDir,
          baseDir,
          projectHarness,
          response: Response.json({
            revision: "structure-v1:bad",
            domains: [{ label: "Broken" }],
          }),
        });
        expect(projectHarness.projects.get(workbenchId)?.archivedAt).toBeNull();
        expect(projectHarness.commandsSeen).toEqual([]);

        // Moving hwc-crm from workbench to hwc removes it from workbench while keeping manualFolder.
        yield* runSync({
          homeDir,
          baseDir,
          projectHarness,
          response: Response.json({
            revision: "structure-v1:moved",
            domains: [
              makeDomain("workbench", {
                label: "Workbench",
                icon: { name: "hammer", color: "amber" },
                repos: [],
              }),
              makeDomain("hwc", {
                label: "HWC",
                icon: { name: "building-2", color: "orange" },
                repos: ["600_apps/hwc-crm"],
              }),
            ],
          }),
        });
        expect(
          projectHarness.projects.get(workbenchId)?.trackedFolders?.map((f) => f.path),
        ).toEqual([manualFolder]);
        expect(projectHarness.projects.get(hwcId)?.trackedFolders?.map((f) => f.path)).toEqual([
          movedRepo,
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
