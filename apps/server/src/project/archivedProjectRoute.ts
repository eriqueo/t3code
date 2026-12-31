import { ProjectId } from "@t3tools/contracts";
import { projectsTrackingFolder } from "@t3tools/shared/projectFolderOwner";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

interface RoutableProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

const LISTED_CHOICES_MAX = 20;

/** An archived project takes no new thread, and no single live project tracks its folder. */
export class ArchivedProjectError extends Schema.TaggedError<ArchivedProjectError>()(
  "ArchivedProjectError",
  {
    projectId: ProjectId,
    projectTitle: Schema.String,
    workspaceRoot: Schema.String,
    /** Whether `choices` all track the folder; otherwise none does and they are the live projects. */
    tracked: Schema.Boolean,
    choices: Schema.Array(Schema.Struct({ id: ProjectId, title: Schema.String })),
  },
) {
  override get message(): string {
    const listed = this.choices
      .slice(0, LISTED_CHOICES_MAX)
      .map((project) => `${project.title} (${project.id})`)
      .join(", ");
    const more = this.choices.length - LISTED_CHOICES_MAX;
    const choices = more > 0 ? `${listed} and ${more} more` : listed;
    const project = `Project "${this.projectTitle}" (${this.workspaceRoot}) is archived`;
    if (this.choices.length === 0)
      return `${project}, and there is no live project to use instead.`;
    return this.tracked
      ? `${project}, and several live projects track its folder. Pick one: ${choices}.`
      : `${project}, and no live project tracks its folder. Live projects: ${choices}.`;
  }
}

/** A worktree started through the owning project cannot start from the base that was asked for. */
export class ArchivedProjectBaseError extends Schema.TaggedError<ArchivedProjectBaseError>()(
  "ArchivedProjectBaseError",
  {
    projectTitle: Schema.String,
    ownerTitle: Schema.String,
    workspaceRoot: Schema.String,
    baseRef: Schema.String,
  },
) {
  override get message(): string {
    return `Project "${this.projectTitle}" is archived, so its worktree starts through "${this.ownerTitle}", which needs a branch to start from. "${this.baseRef}" is not a branch in ${this.workspaceRoot}.`;
  }
}

/** The one live project that tracks an archived project's folder. */
export const archivedProjectOwner = Effect.fn("archivedProjectOwner")(function* <
  P extends RoutableProject,
>(archived: RoutableProject, projects: ReadonlyArray<P>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const live = projects.filter((project) => project.archivedAt == null);
  const folders = new Set([
    archived.workspaceRoot,
    ...live.flatMap((project) => (project.trackedFolders ?? []).map((folder) => folder.path)),
  ]);
  const real = new Map(
    yield* Effect.forEach(
      folders,
      (folder) =>
        fileSystem.realPath(folder).pipe(
          Effect.orElseSucceed(() => folder),
          Effect.map((resolved) => [folder, resolved] as const),
        ),
      { concurrency: 8 },
    ),
  );
  const owners = projectsTrackingFolder(
    live,
    archived.workspaceRoot,
    (folder) => real.get(folder) ?? folder,
  );
  const [owner] = owners;
  if (owner !== undefined && owners.length === 1) return owner;
  return yield* new ArchivedProjectError({
    projectId: archived.id,
    projectTitle: archived.title,
    workspaceRoot: archived.workspaceRoot,
    tracked: owners.length > 1,
    choices: (owners.length > 1 ? owners.map((entry) => entry.project) : live).map(
      ({ id, title }) => ({ id, title }),
    ),
  });
});
