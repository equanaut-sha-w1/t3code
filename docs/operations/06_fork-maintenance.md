# Maintain a local T3 Code fork

Use this workflow when an installed desktop, an editable fork and a downstream app share a machine. The desktop runs its bundled server. A Git checkout takes effect only in a process built or launched from that checkout.

## Identify the source

Keep the public fork as `origin` and the original project as `upstream`. Check each remote's owner and visibility before publishing. In this fork, `studio/t3-fork` combines the browser changes from `codex/browser-tab-pins` with the server and contract changes from `feat/native-project-session-sync`. Keep the topic branches available so a downstream app can take either change independently.

```sh
git status --short --branch
git worktree list
git remote -v
git log -1 --format='%H %s'
git merge-base --is-ancestor codex/browser-tab-pins HEAD
git merge-base --is-ancestor feat/native-project-session-sync HEAD
```

A nonzero ancestry check needs investigation before an update. A squash or cherry-pick changes commit IDs. Compare the patch and run the behavior checks below before deciding a change is missing.

## Exercise an isolated instance

Use the [development toolchain](./00_development.md) from the checkout. Give each running server its own data directory. Keep the installed desktop's data, sign-ins and pairing URLs out of the repository. Skip seeding to avoid copying live history.

```sh
vp install --frozen-lockfile
vp run dev --home-dir "$PWD/.t3" --no-seed
```

For a project move, keep the destination checkout mounted. Wait for the current turn and checkpoint to finish, then use **Move to project…** in the thread menu. Confirm the working directory and branch in the moved thread. Moving a thread keeps its history. Importing provider sessions is a separate operation.

## Test an update or downstream port

Fetch the intended upstream ref and record its full commit. Use `git merge-tree --write-tree HEAD upstream/main` to check for conflicts without changing the checkout. Integrate on a clean branch, then run `vp run check:changed <base>` with the actual pre-integration base. Use the focused checks during development.

```sh
vp test run apps/web/src/rightPanelStore.test.ts apps/web/src/hooks/useRightPanelSurfaceClose.browser.test.tsx
vp test run apps/server/src/project/AgentSessionScanner.test.ts apps/server/src/project/AgentSessionImporter.test.ts
```

- **Browser controls.** Pin one browser tab and leave another unpinned. Bulk close should keep the pinned tab. Unpin it and check that it closes. Verify the Keeper menu opens the intended destinations. Opening a link does not establish vault access.
- **Project sync.** Port the CLI, scanner, importer and contract together. Use the candidate CLI pointed at the isolated server. Run `project sync --json` first and check for truncation. Exercise `--apply` only with disposable provider fixtures. Verify a second pass imports zero duplicates and preserves the active thread. Verify `--full-history` against an older fixture and check that an incompatible server refuses the request.

Before distributing a downstream build, check its product identity against [the trademark policy](../../TRADEMARK.md). Record the installed version separately from the Git commit and repeat the behavior checks on the installed build.
