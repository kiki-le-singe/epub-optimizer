# Releases and CI

## Optional Docker Hub mirror

Docker Hub distribution is opt-in; see [DOCKERHUB.md](DOCKERHUB.md) for account,
repository, credentials and first-upload setup. When `DOCKERHUB_IMAGE` is configured,
finalization mirrors the latest stable tested index after GHCR promotion and branch
synchronization. It never rebuilds images. Missing configuration keeps the optional
job disabled; a failed mirror does not undo GHCR publication. The dedicated manual
mirror workflow retries a published release without creating another version.

## Prepare a version

Commit and push changes to `develop`, then wait for its CI to pass. In GitHub Actions, run **Prepare release** from `main` with a new version such as `3.7.0` or `3.7.0-rc.1`. The workflow checks CI against the current develop commit, creates or updates `codex/release-X.Y.Z`, merges develop into that branch and updates `package.json`. It opens a PR to main, waits for its real pull-request CI and the **Required CI** gate, then merges through GitHub's API with the expected head commit. Only then does it dispatch **Release**, bound to that merged commit. Main's push triggers CI normally. Version downgrades and changes to develop, the PR head or its target during validation stop preparation.

The local alternative is `pnpm release:prepare 3.7.0` with authenticated Git and GitHub CLI access restricted to this repository. It uses the same PR and CI checks; follow it with **Release** on main, setting `expected-sha` to the printed source commit. The prerelease checkbox must match a prerelease suffix in the version. Preparation always uses remote branches: uncommitted or unpushed changes are not included.

### Install the release App and branch rules

Do this in order so branch protection never blocks the old direct-push automation:

1. Merge the automation change into develop after its PR CI passes.
2. Register a private GitHub App on the repository owner's account (for example, `epub-optimizer-release-kiki`). Disable webhooks; no server is required. Give it repository **Contents**, **Pull requests**, **Actions**, and **Workflows** read/write access (Workflows offers write only). Do not grant administration, account or organization permissions.
3. Install the App using **Only select repositories → epub-optimizer**. The registration's “Only on this account” setting alone does not restrict repository access.
4. In **epub-optimizer → Settings → Secrets and variables → Actions**, add the App's **Client ID** as the repository variable `RELEASE_APP_CLIENT_ID`. Generate a private key in the App settings and add its complete PEM contents as the repository secret `RELEASE_APP_PRIVATE_KEY`. Do not commit the key or paste it into a chat. The App ID and Client ID are different fields; use the Client ID here.
5. Promote the automation from develop to main with an ordinary PR and successful CI, without bumping the version or invoking a release. Both branches must have the new workflows before strict rules are enabled.
6. Run **Prepare release** on main with **dry-run** checked and a future version. This checks App token issuance, Git access, develop's push CI and the preparation plan without pushing a branch, opening a PR or dispatching Release. Actual PR creation and merge behavior still need verification on the first authorized release.
7. In the active ruleset for main/develop, keep deletion and force-push protection; enable **Require a pull request before merging** and **Require status checks to pass**, selecting **Required CI** from GitHub Actions and requiring the branch to be up to date. Keep the bypass list empty. For automatic merging, do not require a human approval; adding one intentionally blocks merging until a reviewer approves it and preparation is retried.

The tag ruleset for `v*` should block updates and deletions while allowing creation of new version tags. Do not add the release App to its bypass list.

The App token is explicitly restricted to `kiki-le-singe/epub-optimizer`, limited to the permissions requested by each job, and revoked when the job ends. Preparation requests Actions write access to dispatch Release; finalization only requests Actions read access. GHCR still uses the job's `GITHUB_TOKEN`, not the App token. Missing App configuration fails before release preparation or image promotion.

## Build and validate

CI and Release call the same production audit, quality, Docker and macOS workflows:

- `pnpm audit --prod` checks the committed lockfile without installing dependencies or executing their scripts. Every CI run audits the same ref as the quality and Docker jobs; **Required CI** fails if the audit fails, is cancelled or is skipped. Release audits its source commit before building candidate images or creating/resuming a draft, including retries that reuse an existing image record. Audit findings and registry/network errors block the operation; no severity filter is applied, and only the advisories listed in [Audit exceptions](#audit-exceptions) are ignored. The audit also remains available manually and runs weekly on the default branch.
- Node 22 and 24: frozen dependency installation, compilation, tests and coverage thresholds, installed-package checks, and EPUBCheck E2E. Lint, formatting and TypeScript checks run once on Node 24.
- The installed-package check creates a local tarball (never an npm publication), installs its production dependencies without lifecycle scripts in a separate temporary consumer, audits that consumer, compiles a strict TypeScript client and exercises the installed CLI/API with the pinned external validator. This consumer has its own temporary lockfile: repository overrides and development dependencies are not inherited, only the [audit exceptions](#audit-exceptions). Network, audit or package failures block quality checks. Only generated EPUB fixtures are used, and the package-test log is retained with quality diagnostics.
- The Node 24 job verifies that checkout authentication remains available in a temporary linked worktree, as used by release preparation and branch synchronization. It checks the local Git configuration without printing credentials or making an authenticated network request.
- Native Linux AMD64 and ARM64 runners: image build, all eight Docker/Compose E2E workflows (including opt-in font subsetting), and a Trivy scan of OS and application packages, including Java dependencies that the scanner detects.
- Native macOS ARM64 runner: the [macOS application](DESKTOP.md) is built with the latest Eclipse Temurin 21, packed into its installer, then tested from that installer with a generated book (`pnpm test:desktop`). It runs for PRs to develop, for manual CI runs and in **Release**, which tests the installer it publishes. CI skips it for pushes, release PRs and the `codex/sync-main-develop` PR of this repository, which hold the same code, so a release needs one Mac.
- GitHub sometimes has no free Mac and gives up after 15 minutes. **Required CI** (`scripts/require-checks.ts`) then passes with a warning if every other check succeeded, so a missing Mac does not block a merge: run `pnpm test:desktop` on a Mac first. A macOS job that started must succeed, and **Release** always needs one that succeeded: run its failed jobs again until a Mac is free. A defect of the application found that late needs a new version number, because main already has the current one. After merging without a macOS test, run CI manually on develop once its push checks have finished, before preparing the release: `gh workflow run ci.yml --ref develop`.
- Docker layers are cached per architecture with the GitHub Actions cache backend. Cache restoration is an optimization, not a correctness dependency. A failure to save the cache does not fail the build either; the image is still tested and scanned.
- The runtime and `jre` stages are rebuilt without their layer cache so Debian security updates, including Debian's OpenJDK, are refreshed on every CI and release build. Dependency installation, compilation and the pinned EPUBCheck download still use their own stage caches. For a local security refresh, use `docker build --no-cache-filter jre,runtime --target runtime -t epub-optimizer .`.
- The image is based on Debian 13 (trixie) and ships a Java runtime reduced with `jlink` to the modules EPUBCheck uses, built from Debian's `openjdk-21-jdk-headless` (the `JAVA_PACKAGE` build argument of the `jre` stage); it is about 200 MB smaller than Debian's full JRE. Trivy cannot see that runtime as a Debian package, so `scripts/check-image-java.ts` compares the package and version recorded in `/opt/java/debian-package` and `/opt/java/debian-package-version` with Debian's newest build for the pinned base, and fails the image job when it is older. Images before 3.22.0 (Debian 12, OpenJDK 17) cannot be compared with the Debian 13 base, so the check reports them as unknown. When updating EPUBCheck, recheck the module list in the `Dockerfile` with the `jdeps` command it shows.
- All jobs have time limits. Commands piped through `tee` use Bash with `pipefail`, so saved logs cannot hide a failing test.

PR/CI images remain local to the runner. Release builds push technical `candidate-*` tags to GHCR to preserve provenance and SBOM attestations, then pull and test the exact digests. **These candidates are available in the registry but are not stable distribution tags.** Only digests whose E2E tests and scan policy pass enter the release record. There is no rebuild during promotion.

The runtime uses the pinned Node 24 trixie (Debian 13) image, applies Debian security updates when built, and excludes npm/Corepack, which are only needed during the build.

Trivy writes all vulnerability severities, including unfixed findings, to `trivy.json`. The blocking policy is **CRITICAL with an available fix**. HIGH and unfixed findings remain visible for review. A missing report or scanner error fails the check; do not bypass a failed scan by deleting its report. Scanner database updates can legitimately change results between runs.

### Published image watch

A published image keeps the packages it was built with, so fixes released after it are missing until the next release. **Published image security watch** (`image-security-watch.yml`) runs every Monday and on demand. It scans `ghcr.io/kiki-le-singe/epub-optimizer:latest` with the same Trivy version and policy, runs the Java runtime check and `scripts/check-image-node.ts`, and opens an issue named `Docker image X.Y.Z needs a security rebuild` when one of them finds a fix that an update would bring. It never publishes anything: prepare a patch release, which rebuilds, tests and scans the images before promotion. A runtime check that cannot run fails the workflow instead of opening an issue.

Node.js comes from the digest-pinned `node` base image, so a rebuild keeps the same Node.js and Trivy does not report the runtime itself. The Node.js check compares the image with the release list of nodejs.org and reports security releases of the same major line that the image predates; update the `node` digest in the `Dockerfile` before releasing. Dependabot proposes base image digests weekly; `node` and `debian` are excluded from its default 3-day cooldown because their tags are re-pushed more often than that.

### Audit exceptions

`pnpm.auditConfig.ignoreGhsas` in `package.json` lists the advisories that the production audit and the installed-package check ignore. Add one only when no compatible fix exists and its effect on this project has been checked; any other advisory, including a new one for the same package, still blocks. Remove an entry as soon as the fix can be installed.

| Package                | Advisories                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Added      | Reason                                                                                                                                                                                                                                                                    | Remove when                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `css-what` below 8.1.0 | [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942), [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4), [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) (moderate)                                                                                                                                                                                                                                      | 2026-12-19 | Only 8.1.0 is fixed, but cheerio (through cheerio-select) requires 6.x and svgo 7.x, and a repository override would not reach npm users. A deeply nested selector in an SVG raises an error that the SVG step catches: it reports a warning and keeps the original file. | cheerio and svgo releases accept `css-what` 8.1.0 or newer |
| `domutils` below 4.1.0 | [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf), [GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr) (high), [GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w), [GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762), [GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj), [GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp) (moderate) | 2026-12-22 | There is no fix for 3.x, and cheerio 1.2.0 does not work with 4.x. A crafted book can slow the run down or stop it with an error; an existing output file is kept. The project never calls `getFeed()`.                                                                   | a cheerio release accepts `domutils` 4.1.0 or newer        |

`CONSUMER_ONLY_GHSAS` in `scripts/package-e2e.ts` lists advisories that repository overrides fix. Only the installed-package check ignores them, because npm users do not inherit overrides; the production audit still blocks them.

| Package              | Advisory                                                                        | Added      | Reason                                                                                                                                                                                                                                                      | Remove when                                                                                |
| -------------------- | ------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `parse5` below 8.1.1 | [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84) (high) | 2026-12-22 | cheerio 1.2.0 requires 7.x, and only 8.1.1 is fixed. The repository and the Docker image use 8.1.1 through overrides. The crash needs unpaired surrogate characters, which reading a book file as UTF-8 replaces, so a book did not trigger it in our test. | a cheerio release accepts `parse5` 8.1.1 or newer; remove the three `parse5` overrides too |

## Review and publish

The Release workflow assembles the tested architecture digests and creates:

1. An annotated `vX.Y.Z` tag at the validated source commit.
2. A draft GitHub release. Notes come from `release-notes/vX.Y.Z.md` when present; otherwise GitHub generates notes from the release history.
3. An `EPUB-Optimizer-mac-arm64.dmg` release asset: the macOS installer tested by the same run, checked against the source commit and its SHA-256. Its name never changes, so links to the latest release keep working.
4. A `release-image.json` release asset binding the source commit, version, repository, tested platform digests and final index digest.

**Neither `X.Y.Z` nor `latest` is updated at this stage.** Review the draft and publish it in GitHub. The **Publish release images and sync branches** workflow then verifies the record, promotes the same index to `X.Y.Z`, and updates `latest` only for a stable release with no newer published stable version. Allow this workflow to complete before announcing Docker availability.

Prereleases get their own version tag and never update `latest`. Replaying an older release cannot move latest backwards. Do not modify or remove the image record or delete referenced candidate images; they are needed for finalization and retries.

After promotion, the workflow creates or updates `codex/sync-main-develop` from develop and merges main into that branch. It opens or reuses a synchronization PR to develop, waits for its **Required CI** gate, and merges through GitHub's API. If develop already contains main, no PR is needed. Main and develop are never pushed directly. Conflicts, changed source/target commits and repository rules stop the operation; the PR remains available for inspection.

The dedicated App token triggers ordinary `pull_request` CI without the approval required for PR events generated with `GITHUB_TOKEN`. The coordinator accepts only a successful CI run associated with that PR's exact head and base, with a successful **Required CI** job. A skipped or missing gate fails closed. CI's optional `pull-request` manual input remains available for diagnostics, but a `workflow_dispatch` run cannot satisfy required PR checks and is never accepted by the coordinator. CI remains read-only; privileged workflows never execute PR code with the App token.

Publishing the draft through the GitHub UI triggers finalization. If another workflow publishes it with `GITHUB_TOKEN`, explicitly dispatch the finalization workflow too.

## Update release examples

After a stable release is published and its images are promoted, point the
installation examples at it in an ordinary PR to develop:

```bash
gh release download vX.Y.Z --pattern release-image.json --dir /tmp/release-record
pnpm release:examples X.Y.Z sha256:<the record's "digest">
```

The script rewrites the version, and the tested index digest where an image is
pinned, in `README.md`, `docs/NAS.md`, `docs/DOCKERHUB.md`, the default image of
`compose.watch.yaml` and the image written by `scripts/setup-watch.sh`. It fails if
one of these references is no longer found, and a test requires all of them to
name the same release. It publishes nothing and contacts no registry: check that
both registries serve that digest before merging. Statements about when a feature
was introduced are not changed.

## Retry safely

- Preparation verifies develop's push CI with the same App token used by the coordinator. Missing runs, pending runs and incomplete conclusions are reread every 10 seconds for up to three minutes; a completed unsuccessful run fails immediately. Only the newest matching push run for the pinned develop SHA is eligible, and develop is checked again before creating the preparation branch. Logs identify the SHA, run ID, status and conclusion. Dry runs use this same check.
- Finalization rereads a missing release catalogue entry for up to three minutes. For a published event, it also waits for a stale draft flag to clear and requires the event's exact release ID. A manually dispatched draft is rejected immediately: publish it first. The wait never publishes a draft or promotes images before a published release and its tested image record have been verified. API or authentication errors stop immediately rather than being treated as pending state. Individual GitHub CLI requests retain their existing command time limits.
- Release rereads the candidate index it has just pushed for up to one minute when the registry answers "not found", because a registry can accept an index before it serves it. Any other registry error, such as an authentication or network failure, stops the draft at once, before a tag is created.
- Before the image record exists: rerun Release. An existing tag is accepted only if it points at the exact same source commit. Existing draft notes are preserved.
- After the record exists: rerun Release to repeat the production dependency audit, then verify and reuse the record without rebuilding or rewriting notes. New audit findings can block the retry while leaving the existing draft and record intact. On a new commit, use a new version; never move a released tag.
- PR validation waits at most 45 minutes, within the App token's one-hour lifetime. On timeout, an approval requirement, failed CI or a concurrent branch update, inspect the open PR and retry the originating workflow. Retry failed PR CI through its original pull-request run; a manual dispatch is not equivalent. Keep the `codex/release-*` and `codex/sync-main-develop` branches reserved for automation; retries update them without force pushes.
- GitHub can show the previous head or target commit of a pull request for a moment after a push. Preparation and synchronization reread it for up to three minutes until it shows the expected commits, and never merge meanwhile. Once those commits have been seen, any change stops immediately, as does a closed or draft PR or a target branch that moved.
- If a successful PR workflow is visible before its `Required CI` job is present or completed, preparation and synchronization reread the PR, target branch, newest matching run and all job pages for up to three minutes, within the existing 45-minute limit. Logs identify the PR, run and pending gate state; a timeout leaves the PR open. A completed unsuccessful gate, duplicate gates, changed PR/target or an API/authentication error stops immediately. Only one completed, successful `Required CI` gate can authorize the merge; GitHub still enforces the branch rules and expected PR head.
- If finalization fails: rerun **Publish release images and sync branches**, or dispatch it from main with `tag: vX.Y.Z`. It reuses the recorded digest and can finish synchronization even if the Docker tags were already promoted.
- An absent remote tag is distinct from a network/authentication failure. Network failures stop preparation.
- Legacy releases such as 3.6.0 have no image record and cannot be replayed with the new finalizer. Their existing images remain available.

A manual **Release** rerun must use the original source commit (or the original workflow run) once the version tag exists. A newer main commit with the same version is rejected intentionally.

## Download diagnostics

Every quality and Docker job uploads diagnostics even after failure, retained for 14 days:

- JUnit and coverage reports;
- CLI/Docker logs containing EPUBCheck output;
- JSON reports from generated EPUB fixtures;
- complete Trivy JSON results for image jobs.

E2E scripts copy the generated reports before deleting their temporary fixture directories. Set `EPUB_E2E_ARTIFACT_DIR=reports/e2e` to collect them locally. EPUB files and symlink targets are not exported by the diagnostic helper.

## Token permissions

CI and quality checks use read-only repository access. Only release image jobs get package write access; draft creation gets repository write access. Preparation and synchronization use the repository-scoped App token for Git and PR operations. Their job `GITHUB_TOKEN` stays read-only for repository contents; finalization additionally grants it package write access for GHCR. The App does not bypass repository rules. External actions are pinned by full commit SHA.

## Optional npm distribution

npm publication is separate from Docker promotion and remains a manual operation.
After the npm package and repository-scoped trusted publisher have been configured,
use **Stage released npm package** (`npm-publish.yml`) from main with the latest
published stable tag. It verifies the tag/source/image record and runs Node 22/24
quality checks before the protected `release` environment stages that exact source
using npm OIDC and provenance. The maintainer then approves the staged package on
npm with 2FA; a successful staging workflow does not make the package public. It never publishes a GitHub release or moves Docker
`latest`. First publication requires maintainer authentication; see [NPM.md](NPM.md).
