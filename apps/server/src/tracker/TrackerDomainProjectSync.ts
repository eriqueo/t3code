import {
  CommandId,
  type Project,
  ProjectIconColor,
  type ProjectIconOverride,
  ProjectId,
  type ProjectTrackedFolder,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import { TrackerHub, type TrackerDomainStructureEntry } from "./TrackerHub.ts";

/**
 * Keeps local `~/.t3/projects/domain-<id>` T3 projects dynamically in sync with
 * Tracker's `/api/v1/structure`: creates/un-archives active domain projects, syncs
 * title, icon, and existing repo trackedFolders (preserving manual folders), and
 * archives retired or removed domain projects without deleting threads or folders.
 */
export class TrackerDomainProjectSync extends Context.Service<
  TrackerDomainProjectSync,
  {
    /** Syncs domain projects once against Tracker's structure. Never fails. */
    readonly sync: Effect.Effect<void>;
  }
>()("t3/tracker/TrackerDomainProjectSync") {}

const SYNC_INTERVAL = "2 minutes";
const DOMAIN_SLUG_RE = /^[a-z][a-z0-9-]{1,23}$/;
const LUCIDE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isProjectIconColor = Schema.is(ProjectIconColor);

const DEFAULT_DOMAIN_ICONS: Readonly<
  Record<string, { readonly name: string; readonly color: ProjectIconColor }>
> = {
  datax: { name: "database", color: "blue" },
  infra: { name: "server", color: "violet" },
  hwc: { name: "building-2", color: "orange" },
  workbench: { name: "hammer", color: "amber" },
  home: { name: "house", color: "cyan" },
  personal: { name: "user-round", color: "green" },
};

const FALLBACK_ICON_COLORS: ReadonlyArray<ProjectIconColor> = [
  "blue",
  "orange",
  "cyan",
  "violet",
  "green",
  "amber",
  "teal",
  "rose",
];

export function isManagedActiveDomain(domain: TrackerDomainStructureEntry): boolean {
  return !domain.retired && domain.configured && DOMAIN_SLUG_RE.test(domain.id);
}

function resolveDomainProjectIcon(domain: TrackerDomainStructureEntry): ProjectIconOverride {
  if (
    domain.icon !== null &&
    LUCIDE_NAME_RE.test(domain.icon.name) &&
    isProjectIconColor(domain.icon.color)
  ) {
    return { kind: "lucide", name: domain.icon.name, color: domain.icon.color };
  }
  const fallback = DEFAULT_DOMAIN_ICONS[domain.id];
  if (fallback !== undefined) {
    return { kind: "lucide", name: fallback.name, color: fallback.color };
  }
  let hash = 0;
  for (let i = 0; i < domain.id.length; i += 1) {
    hash = (hash * 31 + domain.id.charCodeAt(i)) >>> 0;
  }
  const color = FALLBACK_ICON_COLORS[hash % FALLBACK_ICON_COLORS.length] ?? "blue";
  return { kind: "lucide", name: "folder", color };
}

function sameIcon(
  existing: ProjectIconOverride | null | undefined,
  desired: ProjectIconOverride,
): boolean {
  if (existing == null || existing.kind !== desired.kind) return false;
  if (existing.kind === "lucide" && desired.kind === "lucide") {
    return existing.name === desired.name && existing.color === desired.color;
  }
  return false;
}

function extractDomainSlugUnder(projectsRoot: string, workspaceRoot: string): string | null {
  const normalizedBase = normalizeProjectPathForComparison(projectsRoot).replaceAll("\\", "/");
  const normalizedRoot = normalizeProjectPathForComparison(workspaceRoot).replaceAll("\\", "/");
  const prefix = `${normalizedBase}/domain-`;
  if (!normalizedRoot.startsWith(prefix)) return null;
  const slug = normalizedRoot.slice(prefix.length);
  return DOMAIN_SLUG_RE.test(slug) ? slug : null;
}

const make = Effect.gen(function* () {
  const hub = yield* TrackerHub;
  const projects = yield* ProjectService.ProjectService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const random = yield* SecureRandom.SecureRandom;
  const permit = yield* Semaphore.make(1);

  const domainProjectsDir = path.join(serverConfig.baseDir, "projects");
  const nextCommandId = Effect.map(random.uuidV4(), (id) =>
    CommandId.make(`server:tracker-domain-sync:${id}`),
  );

  const resolveExistingRepoFolders = Effect.fn(
    "TrackerDomainProjectSync.resolveExistingRepoFolders",
  )(function* (repos: ReadonlyArray<string>) {
    const folders: Array<ProjectTrackedFolder> = [];
    const seen = new Set<string>();
    for (const rel of repos) {
      const trimmed = rel.trim();
      const relative = trimmed.startsWith("~/") ? trimmed.slice(2) : trimmed;
      if (!relative || relative.startsWith("/") || relative.split("/").includes("..")) {
        continue;
      }
      const abs = path.join(homeDirectory, relative);
      const isDir = yield* fileSystem.stat(abs).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      if (!isDir) continue;
      const normalized = normalizeProjectPathForComparison(abs);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      folders.push({
        path: abs,
        name: path.basename(abs) || relative,
      });
    }
    return folders;
  });

  const syncDomain = Effect.fn("TrackerDomainProjectSync.syncDomain")(
    function* (
      domain: TrackerDomainStructureEntry,
      byRoot: ReadonlyMap<string, Project>,
      otherDomainRepoKeys: ReadonlySet<string>,
    ) {
      const workspaceRoot = path.join(domainProjectsDir, `domain-${domain.id}`);
      yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true });
      const desiredIcon = resolveDomainProjectIcon(domain);
      const desiredFolders = yield* resolveExistingRepoFolders(domain.repos);
      const desiredFolderKeys = new Set(
        desiredFolders.map((folder) => normalizeProjectPathForComparison(folder.path)),
      );
      const rootKey = normalizeProjectPathForComparison(workspaceRoot);

      let existing = byRoot.get(rootKey);
      if (existing === undefined) {
        const lookup = yield* projects.getByWorkspaceRoot(workspaceRoot);
        if (Option.isSome(lookup)) {
          existing = lookup.value;
        }
      }

      if (existing === undefined) {
        const created = yield* projects
          .create({
            commandId: yield* nextCommandId,
            projectId: ProjectId.make(yield* random.uuidV4()),
            title: domain.label,
            workspaceRoot,
            projectIcon: desiredIcon,
            ...(desiredFolders.length > 0 ? { trackedFolders: desiredFolders } : {}),
          })
          .pipe(
            Effect.map((project) => ({ created: true as const, project })),
            Effect.catchTags({
              ProjectConflictError: (conflict) =>
                projects.getById(conflict.conflictingProjectId).pipe(
                  Effect.map((found) => ({
                    created: false as const,
                    project: Option.getOrUndefined(found),
                  })),
                ),
            }),
          );
        if (created.created || created.project === undefined) {
          return;
        }
        existing = created.project;
      }

      const existingFolders = existing.trackedFolders ?? [];
      const keptFolders = existingFolders.filter((folder) => {
        const key = normalizeProjectPathForComparison(folder.path);
        return desiredFolderKeys.has(key) || !otherDomainRepoKeys.has(key);
      });
      const removedObsolete = keptFolders.length !== existingFolders.length;
      const keptKeys = new Set(
        keptFolders.map((folder) => normalizeProjectPathForComparison(folder.path)),
      );
      const missingFolders = desiredFolders.filter(
        (folder) => !keptKeys.has(normalizeProjectPathForComparison(folder.path)),
      );
      const needsTitle = existing.title !== domain.label;
      const needsIcon = !sameIcon(existing.projectIcon, desiredIcon);
      const needsUnarchive = existing.archivedAt != null;
      const needsFolders = removedObsolete || missingFolders.length > 0;

      if (!needsTitle && !needsIcon && !needsUnarchive && !needsFolders) {
        return;
      }

      yield* projects.update({
        commandId: yield* nextCommandId,
        projectId: existing.id,
        ...(needsTitle ? { title: domain.label } : {}),
        ...(needsIcon ? { projectIcon: desiredIcon } : {}),
        ...(needsUnarchive ? { archived: false } : {}),
        ...(removedObsolete
          ? { trackedFolders: [...keptFolders, ...missingFolders] }
          : missingFolders.length > 0
            ? { trackFolders: missingFolders }
            : {}),
      });
    },
    (effect, domain) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("tracker.domain-project-sync.domain-failed", {
                domain: domain.id,
                cause,
              }),
        ),
      ),
  );

  const sync = Effect.gen(function* () {
    // An unreachable hub fails here and leaves existing projects untouched.
    const structure = yield* hub.structure;
    if (structure.domains.length === 0) {
      return;
    }

    const activeDomains = structure.domains.filter(isManagedActiveDomain);
    const activeSlugs = new Set(activeDomains.map((domain) => domain.id));

    const snapshot = yield* projects.snapshot;
    const byRoot = new Map<string, Project>();
    for (const project of snapshot.projects) {
      if (project.deletedAt !== null) continue;
      byRoot.set(normalizeProjectPathForComparison(project.workspaceRoot), project);
    }

    const repoKeysByDomain = new Map<string, Set<string>>();
    for (const domain of activeDomains) {
      const keys = new Set<string>();
      for (const rel of domain.repos) {
        const trimmed = rel.trim();
        const relative = trimmed.startsWith("~/") ? trimmed.slice(2) : trimmed;
        if (!relative || relative.startsWith("/") || relative.split("/").includes("..")) continue;
        keys.add(normalizeProjectPathForComparison(path.join(homeDirectory, relative)));
      }
      repoKeysByDomain.set(domain.id, keys);
    }

    for (const domain of activeDomains) {
      const otherKeys = new Set<string>();
      for (const [otherId, keys] of repoKeysByDomain) {
        if (otherId === domain.id) continue;
        for (const key of keys) otherKeys.add(key);
      }
      yield* syncDomain(domain, byRoot, otherKeys);
    }

    for (const project of snapshot.projects) {
      if (project.deletedAt !== null || project.archivedAt != null) continue;
      const slug = extractDomainSlugUnder(domainProjectsDir, project.workspaceRoot);
      if (slug === null || activeSlugs.has(slug)) continue;
      yield* projects
        .update({
          commandId: yield* nextCommandId,
          projectId: project.id,
          archived: true,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("tracker.domain-project-sync.archive-failed", {
                  projectId: project.id,
                  slug,
                  cause,
                }),
          ),
        );
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logDebug("tracker.domain-project-sync.skipped", { cause }),
    ),
    permit.withPermits(1),
    Effect.withSpan("TrackerDomainProjectSync.sync"),
  );

  yield* forkParked(sync.pipe(Effect.repeat(Schedule.spaced(SYNC_INTERVAL))));
  return TrackerDomainProjectSync.of({ sync });
});

export const layer = Layer.effect(TrackerDomainProjectSync, make);
