import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { isSshRemoteUrl } from "@t3tools/shared/sourceControl";
import { gitHubPublicSshAlias } from "@t3tools/source-control-github/shared/definition";

import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

export const requiresGitHubFork = (key: string) =>
  /^github\.com\/contractorcto\/(datax|dx-mcp)$/u.test(key);

export function pullRequestPushRepositoryKey(url: string): string {
  if (isSshRemoteUrl(url)) {
    const remote = parseGitRemoteRepository(url);
    if (remote !== null && gitHubPublicSshAlias(remote.host)) return `github.com/${remote.path}`;
  }
  return sourceControlDefinitions.canonicalRepositoryKey(
    sourceControlDefinitions.repositoryKeyFromRemote(url),
  );
}
