import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("provisions a worktree from the requested base at a bare project root", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bare-workflow-" });
      const cwd = path.join(parent, "project");
      const existing = path.join(parent, "existing");
      const checkout = path.join(parent, "checkout");
      yield* fileSystem.makeDirectory(cwd);
      const root = yield* fileSystem.realPath(cwd);
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (at: string, ...args: string[]) =>
        driver.execute({ operation: "test.bareWorkflow", cwd: at, args });
      yield* git(cwd, "init", "-b", "main");
      yield* git(cwd, "config", "user.email", "test@example.test");
      yield* git(cwd, "config", "user.name", "Test");
      yield* git(cwd, "commit", "--allow-empty", "-m", "requested base");
      yield* git(cwd, "branch", "requested");
      yield* git(cwd, "commit", "--allow-empty", "-m", "default HEAD");
      yield* git(cwd, "config", "core.bare", "true");
      yield* git(cwd, "worktree", "add", "--detach", existing, "main");
      const head = (at: string, ref = "HEAD") =>
        git(at, "rev-parse", "--verify", ref).pipe(Effect.map(({ stdout }) => stdout.trim()));
      const defaultHead = yield* head(cwd);
      const requestedHead = yield* head(cwd, "requested");

      assert.isTrue(yield* workflow.hasCommit({ cwd, refName: "requested" }));
      assert.isFalse(yield* workflow.hasCommit({ cwd, refName: "missing" }));
      assert.equal(yield* workflow.repositoryRoot(cwd), root);
      assert.isNull(yield* workflow.repositoryRoot(parent));
      assert.equal(yield* workflow.repositoryRoot(existing), yield* fileSystem.realPath(existing));
      yield* workflow.createWorktree({
        cwd,
        path: checkout,
        refName: "requested",
        newRefName: "delegated",
      });

      assert.notEqual(defaultHead, requestedHead);
      assert.equal(yield* head(checkout), requestedHead);
      assert.equal(yield* head(cwd), defaultHead);
      assert.equal(yield* head(existing), defaultHead);
      assert.equal((yield* git(cwd, "rev-parse", "--is-bare-repository")).stdout.trim(), "true");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(VcsDriverRegistry.layer),
          Layer.provide(
            Layer.unwrap(
              GitVcsDriver.GitVcsDriver.pipe(
                Effect.map((driver) =>
                  Layer.mock(GitManager.GitManager)({
                    createWorktree: driver.createWorktree,
                  }),
                ),
              ),
            ),
          ),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-bare-workflow-" }),
          ),
        ),
      ),
    ),
  );

  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("reads no HEAD path from a removed worktree without spawning Git", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-wt-" });
      const removed = `${parent}/removed`;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      assert.strictEqual(yield* workflow.headPath(removed), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git in ${input.cwd}`),
            }),
          ),
        ),
      ),
    ),
  );
});
