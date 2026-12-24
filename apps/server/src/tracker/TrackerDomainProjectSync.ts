import {
  CommandId,
  type Project,
  type ProjectIconColor,
  type TrackerV2Domain,
  type ProjectIconOverride,
  ProjectId,
} from "@t3tools/contracts";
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
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import { TrackerV2Hub } from "./TrackerV2Hub.ts";

/** Pausing a domain stops automation. Its project and manually tracked folders stay available. */
export class TrackerDomainProjectSync extends Context.Service<
  TrackerDomainProjectSync,
  {
    /** Syncs domain projects once against Tracker's structure. Never fails. */
    readonly sync: Effect.Effect<void>;
  }
>()("t3/tracker/TrackerDomainProjectSync") {}

const SYNC_INTERVAL = "2 minutes";
const DOMAIN_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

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

function resolveDomainProjectIcon(domain: TrackerV2Domain): ProjectIconOverride {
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
  const hub = yield* TrackerV2Hub;
  const projects = yield* ProjectService.ProjectService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const permit = yield* Semaphore.make(1);

  const domainProjectsDir = path.join(serverConfig.baseDir, "projects");
  const nextCommandId = Effect.map(random.uuidV4(), (id) =>
    CommandId.make(`server:tracker-domain-sync:${id}`),
  );

  const syncDomain = Effect.fn("TrackerDomainProjectSync.syncDomain")(
    function* (domain: TrackerV2Domain, byRoot: ReadonlyMap<string, Project>) {
      const workspaceRoot = path.join(domainProjectsDir, `domain-${domain.id}`);
      yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true });
      const desiredIcon = resolveDomainProjectIcon(domain);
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

      const needsTitle = existing.title !== domain.label;
      const needsIcon = !sameIcon(existing.projectIcon, desiredIcon);
      const needsUnarchive = existing.archivedAt != null;

      if (!needsTitle && !needsIcon && !needsUnarchive) {
        return;
      }

      yield* projects.update({
        commandId: yield* nextCommandId,
        projectId: existing.id,
        ...(needsTitle ? { title: domain.label } : {}),
        ...(needsIcon ? { projectIcon: desiredIcon } : {}),
        ...(needsUnarchive ? { archived: false } : {}),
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
    const { domains: activeDomains } = yield* hub.domains;
    if (
      activeDomains.length === 0 ||
      activeDomains.some((domain) => !DOMAIN_SLUG_RE.test(domain.id) || !domain.label.trim())
    )
      return;
    const activeSlugs = new Set(activeDomains.map((domain) => domain.id));

    const snapshot = yield* projects.snapshot;
    const byRoot = new Map<string, Project>();
    for (const project of snapshot.projects) {
      if (project.deletedAt !== null) continue;
      byRoot.set(normalizeProjectPathForComparison(project.workspaceRoot), project);
    }

    for (const domain of activeDomains) {
      yield* syncDomain(domain, byRoot);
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
