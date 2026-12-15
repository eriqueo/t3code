import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { isSshRemoteUrl } from "@t3tools/shared/sourceControl";
import { gitHubPublicSshAlias } from "@t3tools/source-control-github/shared/definition";
import * as Effect from "effect/Effect";

import { sshResolvedRemoteUrl } from "../project/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

export const requiresGitHubFork = (key: string) =>
  /^github\.com\/contractorcto\/(datax|dx-mcp)$/u.test(key);

export const isGitHubForkCandidate = (key: string) =>
  /^github\.com\/(?!contractorcto\/)[\w-]+\/[\w.-]+$/u.test(key);

export const resolvePullRequestPushRepositoryKey = (url: string) =>
  sshResolvedRemoteUrl(url).pipe(
    Effect.map((resolved) => {
      const remote = parseGitRemoteRepository(resolved);
      if (remote === null) return null;
      const key = pullRequestPushRepositoryKey(resolved);
      // The GitHub naming convention is enough to deny an upstream push. A fork needs the
      // actual SSH host, which a hint from the alias alone does not establish.
      return isSshRemoteUrl(resolved) &&
        gitHubPublicSshAlias(remote.host) &&
        !requiresGitHubFork(key)
        ? `ssh://${remote.host}/${remote.path}`
        : key;
    }),
  );

export function pullRequestPushRepositoryKey(url: string): string {
  if (isSshRemoteUrl(url)) {
    const remote = parseGitRemoteRepository(url);
    if (remote !== null && gitHubPublicSshAlias(remote.host)) return `github.com/${remote.path}`;
  }
  return sourceControlDefinitions.canonicalRepositoryKey(
    sourceControlDefinitions.repositoryKeyFromRemote(url),
  );
}
