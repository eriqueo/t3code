import { isSameOrInsideProjectPath, normalizeProjectPathForComparison } from "./path.ts";

interface FolderProject {
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

export interface TrackingProject<P> {
  readonly project: P;
  /** The project's tracked folder that is, or holds, the folder asked about. */
  readonly trackedPath: string;
}

/**
 * The live projects that track `folder`, or the closest tracked folder around it. More than one
 * means the folder has no single owner. `resolve` lets a server compare symlink targets.
 */
export function projectsTrackingFolder<P extends FolderProject>(
  projects: ReadonlyArray<P>,
  folder: string,
  resolve: (path: string) => string = (path) => path,
): ReadonlyArray<TrackingProject<P>> {
  const target = resolve(folder);
  let closest = 0;
  let owners: Array<TrackingProject<P>> = [];
  for (const project of projects) {
    if (project.archivedAt != null) continue;
    let depth = 0;
    let trackedPath = "";
    for (const { path } of project.trackedFolders ?? []) {
      const tracked = resolve(path);
      const length = normalizeProjectPathForComparison(tracked).length;
      if (length > depth && isSameOrInsideProjectPath(tracked, target)) {
        depth = length;
        trackedPath = path;
      }
    }
    if (depth === 0 || depth < closest) continue;
    if (depth > closest) owners = [];
    closest = depth;
    owners.push({ project, trackedPath });
  }
  return owners;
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
