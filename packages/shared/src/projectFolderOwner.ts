import { normalizeProjectPathForComparison } from "./path.ts";

interface FolderProject {
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

export interface TrackingProject<P> {
  readonly project: P;
  /** The folder as the project lists it. */
  readonly trackedPath: string;
}

/**
 * The live projects that list `folder` itself among their tracked folders. More than one means it
 * has no single owner. A folder inside a tracked one has none: it can be another repository.
 * `resolve` lets a server compare symlink targets.
 */
export function projectsTrackingFolder<P extends FolderProject>(
  projects: ReadonlyArray<P>,
  folder: string,
  resolve: (path: string) => string = (path) => path,
): ReadonlyArray<TrackingProject<P>> {
  const keyOf = (path: string) => normalizeProjectPathForComparison(resolve(path));
  const target = keyOf(folder);
  return projects.flatMap((project) => {
    if (project.archivedAt != null) return [];
    const tracked = project.trackedFolders?.find(({ path }) => keyOf(path) === target);
    return tracked === undefined ? [] : [{ project, trackedPath: tracked.path }];
  });
}

/**
 * What adding `folder` again should open: its project, or the live project that tracks the folder
 * once its own project is archived. Bringing the old one back would split the folder's threads.
 */
export function projectToReopen<P extends FolderProject>(
  projects: ReadonlyArray<P>,
  existing: P,
): P {
  if (existing.archivedAt == null) return existing;
  return projectsTrackingFolder(projects, existing.workspaceRoot)[0]?.project ?? existing;
}
