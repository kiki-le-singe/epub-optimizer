import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  assertVersion,
  compareVersions,
  parseRemoteTag,
  validateRecord,
} from "../../scripts/release-helpers.js";
import { scanFailures } from "../../scripts/check-image-scan.js";
import { saveDiagnostics } from "../../scripts/ci-diagnostics.js";

const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);
const amd64 = "sha256:" + "c".repeat(64);
const arm64 = "sha256:" + "d".repeat(64);
const image = "ghcr.io/example/epub";
const record = {
  schema: 1 as const,
  version: "3.7.0",
  sha,
  image,
  digest,
  platforms: { amd64, arm64 },
};
const installer = "EPUB-Optimizer-mac-arm64.dmg";
const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

function fixture(overrides: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epub-release-test-"));
  dirs.push(dir);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const state = {
    sha,
    digest,
    amd64,
    arm64,
    record,
    draft: true,
    tag: sha,
    version: "3.7.0",
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: state.version }));
  fs.mkdirSync(path.join(dir, "digests"));
  for (const [arch, value] of Object.entries({ amd64, arm64 })) {
    fs.writeFileSync(
      path.join(dir, "digests", `${arch}.json`),
      JSON.stringify({ arch, sha, digest: value })
    );
  }

  fs.mkdirSync(path.join(dir, "desktop-installer"));
  fs.writeFileSync(path.join(dir, "desktop-installer", installer), "tested installer");
  fs.writeFileSync(
    path.join(dir, "desktop-installer", "desktop.json"),
    JSON.stringify({
      sha: state.installerSha ?? sha,
      file: installer,
      sha256: createHash("sha256")
        .update(state.installerChanged ? "another installer" : "tested installer")
        .digest("hex"),
    })
  );

  const stub = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const s = JSON.parse(fs.readFileSync(process.env.RELEASE_TEST_STATE));
const cmd = path.basename(process.argv[1]); let args = process.argv.slice(2);
fs.appendFileSync(process.env.RELEASE_TEST_LOG, JSON.stringify([cmd,...args])+'\\n');
const write = x => process.stdout.write(typeof x === 'string' ? x : JSON.stringify(x));
if(cmd === 'git') {
 if(args[0] === '-C') args = args.slice(2);
 if(args[0] === 'remote') write(s.wrongOrigin?'https://github.com/other/repo.git':'https://github.com/example/epub.git');
 if(args[0] === 'worktree' && args[1] === 'add') { fs.mkdirSync(args[3],{recursive:true}); fs.writeFileSync(path.join(args[3],'package.json'),JSON.stringify({name:'fixture',version:s.version},null,2)); }
 if(args[0] === 'show') write(JSON.stringify({version:s.version}));
 if(args[0] === 'ls-remote' && args.includes('--heads')) process.exit(2);
 if(args[0] === 'ls-remote') { if(s.remoteError) process.exit(128); if(!s.tag) process.exit(2); write(s.tag+'\\trefs/tags/v'+s.version+'^{}\\n'); }
 if(args[0] === 'rev-parse') write(args[1]==='origin/develop' && s.sync ? 'e'.repeat(40) : s.sha);
 if(args[0] === 'merge-base') { if(s.sync && args[3]==='e'.repeat(40)) process.exit(1); if(s.diverged && args[2]==='e'.repeat(40)) process.exit(1); process.exit(0); }
 if(args[0] === 'push' && s.rejectPush) process.exit(1);
} else if(cmd === 'gh') {
 if(args[0] === 'api') {
  const endpoint = args.find(x=>x.startsWith('repos/'));
  if(endpoint.includes('/releases/assets/')) write(s.record);
  else if(endpoint.includes('/releases?')) {
   const releases = s.noRelease ? [] : [{id:1,tag_name:'v'+s.version,draft:s.draft,prerelease:s.version.includes('-'),assets:s.noRecord?[]:[{id:1,name:'release-image.json'}],html_url:'https://example.test/release'}];
   if(s.newer) releases.push({id:2,tag_name:'v4.0.0',draft:false,prerelease:false,assets:[]});
   write([releases]);
  } else if(endpoint.endsWith('/releases/generate-notes')) write({body:'Generated notes'});
  else if(endpoint.endsWith('/releases')) write({id:1,tag_name:'v'+s.version,draft:true,prerelease:false,assets:[],html_url:'https://example.test/release'});
  else if(endpoint.includes('/pulls?')) write(s.existingPR ? [{html_url:'https://example.test/pr/8',number:8}] : []);
  else if(endpoint.endsWith('/pulls/8/merge')) write({merged:true,sha:s.sha});
  else if(endpoint.endsWith('/pulls/8')) write({number:8,state:'open',merged:false,draft:false,mergeable:true,head:{sha:s.sha,ref:s.preparing?'codex/release-3.8.0':'codex/sync-main-develop',repo:{full_name:'example/epub'}},base:{sha:s.preparing?s.sha:'e'.repeat(40),ref:s.preparing?'main':'develop',repo:{full_name:'example/epub'}}});
  else if(endpoint.includes('/actions/workflows/ci.yml/runs?')) write({workflow_runs:[{id:9,event:endpoint.includes('event=push')?'push':'pull_request',head_branch:'develop',head_sha:s.sha,status:'completed',conclusion:s.ciFailed?'failure':'success',pull_requests:[{number:8,head:{sha:s.sha},base:{sha:s.preparing?s.sha:'e'.repeat(40)}}]}]});
  else if(endpoint.includes('/actions/runs/9/jobs?')) write({total_count:1,jobs:[{name:'Required CI',status:'completed',conclusion:'success'}]});
  else if(endpoint.endsWith('/branches/main')) write({commit:{sha:s.sha}});
  else if(endpoint.endsWith('/branches/develop')) write({commit:{sha:s.developMoved?'f'.repeat(40):s.sync?'e'.repeat(40):s.sha}});
  else if(endpoint.endsWith('/pulls')) write({html_url:'https://example.test/pr/8',number:8});
  else throw new Error('Unexpected API request: '+endpoint);
 }
} else if(cmd === 'docker') {
 if(args.includes('inspect')) { const ref = args[3];
 const seen = path.join(path.dirname(process.env.RELEASE_TEST_STATE), 'index-seen');
 if(s.indexDelay && ref.includes(':candidate-') && !fs.existsSync(seen)) { fs.writeFileSync(seen, ''); process.stderr.write('ERROR: '+ref+': not found\\n'); process.exit(1); }
 if(s.indexDenied && ref.includes(':candidate-')) { process.stderr.write('ERROR: denied: permission_denied\\n'); process.exit(1); }
 const current = ref.endsWith('@'+s.amd64) ? s.amd64 : ref.endsWith('@'+s.arm64) ? s.arm64 : s.digest;
 write({digest:current,manifests:(current===s.digest?[s.amd64,s.tampered?'sha256:'+'f'.repeat(64):s.arm64]:[current]).map(digest=>({digest}))}); }
}
`;
  for (const cmd of ["git", "gh", "docker"])
    fs.writeFileSync(path.join(bin, cmd), stub, { mode: 0o755 });
  return (command: string, ...args: string[]) => {
    const log = path.join(dir, "calls.jsonl");
    fs.writeFileSync(log, "");
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        path.resolve(state.preparing ? "scripts/prepare-release.ts" : "scripts/release.ts"),
        command,
        ...args,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: bin + path.delimiter + process.env.PATH,
          GITHUB_REPOSITORY: "example/epub",
          GITHUB_REF: "refs/heads/main",
          GITHUB_OUTPUT: path.join(dir, "output"),
          GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
          RELEASE_TAG: "v" + state.version,
          EXPECTED_RELEASE_SHA: String(state.expectedSha ?? ""),
          EXPECTED_RELEASE_ID: String(state.expectedReleaseId ?? ""),
          PRERELEASE: String(state.version.includes("-")),
          RELEASE_TEST_STATE: path.join(dir, "state.json"),
          RELEASE_TEST_LOG: log,
        },
      }
    );
    return { ...result, calls: fs.readFileSync(log, "utf8") };
  };
}

describe("release safety", { timeout: 20_000 }, () => {
  it("distinguishes absent tags from network failures and peels annotated tags", () => {
    expect(parseRemoteTag(2, "")).toBeUndefined();
    expect(() => parseRemoteTag(128, "")).toThrow("network/authentication");
    expect(
      parseRemoteTag(0, `${"e".repeat(40)}\trefs/tags/v3.7.0\n${sha}\trefs/tags/v3.7.0^{}`)
    ).toBe(sha);
  });
  it("validates versions, prerelease flags and numeric ordering", () => {
    expect(() => assertVersion("03.7.0")).toThrow();
    expect(() => assertVersion("3.7.0-rc.01")).toThrow();
    expect(() => assertVersion("3.7.0", true)).toThrow();
    expect(compareVersions("3.10.0", "3.9.0")).toBe(1);
    expect(compareVersions("3.7.0-rc.10", "3.7.0-rc.2")).toBe(1);
    expect(compareVersions("3.7.0-rc.2", "3.7.0")).toBe(-1);
  });
  it("requires both tested architectures and the exact source commit", () => {
    expect(() => validateRecord(record, "3.7.0", sha, image)).not.toThrow();
    expect(() => validateRecord({ ...record, sha: "e".repeat(40) }, "3.7.0", sha, image)).toThrow();
    expect(() =>
      validateRecord({ ...record, platforms: { amd64 } }, "3.7.0", sha, image)
    ).toThrow();
  });
  it("reuses a completed image record when planning a retry", () => {
    const result = fixture()("plan");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("build=false");
  });
  it("can resume after a tag was created but before a record was saved", () => {
    const result = fixture({ noRecord: true })("plan");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("build=true");
  });
  it("refuses a tag pointing at another commit without publishing anything", () => {
    const result = fixture({ tag: "f".repeat(40) })("plan");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("different commit");
    expect(result.calls).not.toContain('"docker"');
  });
  it("preserves a draft's notes and image record on retry", () => {
    const result = fixture()("draft");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("preserving notes");
    expect(result.calls).not.toContain('"POST"');
    expect(result.calls).not.toContain('"create"');
  });
  it("creates a fresh draft and its record without promoting stable Docker tags", () => {
    const result = fixture({ noRelease: true, tag: null })("draft");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain('"tag","-a","v3.7.0"');
    expect(result.calls).toContain('"POST","repos/example/epub/releases"');
    const uploads = result.calls.split("\n").filter((call) => call.includes('"release","upload"'));
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toContain(`desktop-installer/${installer}`);
    expect(uploads[1]).toContain("release-image.json");
    expect(result.calls).not.toContain(image + ":latest");
    expect(result.calls).not.toContain(image + ":3.7.0");
  });
  it.each([
    [{ installerSha: "f".repeat(40) }, "does not match this commit"],
    [{ installerChanged: true }, "changed after it was tested"],
  ])("refuses a macOS installer that is not the tested one, before tagging", (state, message) => {
    const result = fixture({ noRelease: true, tag: null, ...state })("draft");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.calls).not.toContain('"tag","-a"');
    expect(result.calls).not.toContain('"imagetools","create"');
    expect(result.calls).not.toContain('"release","upload"');
  });
  it("waits for a freshly pushed index the registry does not show yet, then drafts", () => {
    const result = fixture({ noRelease: true, tag: null, indexDelay: true })("draft");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("not visible in the registry yet");
    expect(result.calls.match(/"inspect","ghcr\.io\/example\/epub:candidate-/g)).toHaveLength(2);
    expect(result.calls).toContain('"tag","-a","v3.7.0"');
    expect(result.calls).toContain('"release","upload","v3.7.0"');
  });
  it("fails at once, before tagging, when the registry refuses the index read", () => {
    const result = fixture({ noRelease: true, tag: null, indexDenied: true })("draft");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("permission_denied");
    expect(result.calls.match(/"inspect","ghcr\.io\/example\/epub:candidate-/g)).toHaveLength(1);
    expect(result.calls).not.toContain('"tag","-a"');
    expect(result.calls).not.toContain('"POST","repos/example/epub/releases"');
  });
  it("rejects an index whose contents differ from the tested platform digests", () => {
    const result = fixture({ draft: false, tampered: true })("finalize");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("differs from the tested images");
    expect(result.calls).not.toContain('"create"');
  });
  it("refuses to promote an unpublished draft", () => {
    const result = fixture()("finalize");
    expect(result.status).toBe(1);
    expect(result.calls).not.toContain('"docker"');
  });
  it("rejects a published event for a different release ID before any image operation", () => {
    const result = fixture({ draft: false, expectedReleaseId: 2 })("finalize");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ID 1, expected 2");
    expect(result.calls).not.toContain('"docker"');
  });
  it("promotes a stable published release without rebuilding", () => {
    const result = fixture({ draft: false })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain(image + ":3.7.0");
    expect(result.calls).toContain(image + ":latest");
    expect(result.calls).not.toContain('"build"');
  });
  it("never moves latest backwards when finalizing an older release", () => {
    const result = fixture({ draft: false, newer: true })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).not.toContain(image + ":latest");
  });
  it("does not promote a prerelease to latest", () => {
    const result = fixture({
      version: "3.7.0-rc.1",
      draft: false,
      record: { ...record, version: "3.7.0-rc.1" },
    })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).not.toContain(image + ":latest");
  });
  it("synchronizes through a checked PR without pushing to develop or dispatching manual CI", () => {
    const result = fixture({ draft: false, sync: true })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain('"HEAD:refs/heads/codex/sync-main-develop"');
    expect(result.calls).toContain('"POST","repos/example/epub/pulls"');
    expect(result.calls).toContain('"PUT","repos/example/epub/pulls/8/merge"');
    expect(result.calls).not.toContain(`${sha}:refs/heads/develop`);
    expect(result.calls).not.toContain('"workflow","run"');
  });
  it("reuses an existing synchronization PR", () => {
    const result = fixture({ draft: false, sync: true, existingPR: true })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).not.toContain('"POST"');
    expect(result.calls).toContain('"PUT","repos/example/epub/pulls/8/merge"');
  });
  it("leaves a failed synchronization PR open and allows finalization to be retried", () => {
    const result = fixture({ draft: false, sync: true, ciFailed: true })("finalize");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CI failed");
    expect(result.calls).not.toContain('"PUT"');
  });
  it("does not create a PR when develop already contains main", () => {
    const result = fixture({ draft: false })("finalize");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).not.toContain('"POST"');
    expect(result.calls).not.toContain('"push"');
  });
  it("refuses release dispatch if main moved after preparation", () => {
    const result = fixture({ expectedSha: "f".repeat(40) })("plan");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("main changed after release preparation");
    expect(result.calls).not.toContain('"docker"');
  });
  it("prepares the version in a PR and never pushes main directly", () => {
    const result = fixture({ preparing: true, tag: null })("3.8.0");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain('"HEAD:refs/heads/codex/release-3.8.0"');
    expect(result.calls).toContain('"PUT","repos/example/epub/pulls/8/merge"');
    expect(result.calls).not.toContain('"HEAD:main"');
  });
  it("stops preparation on failed develop CI before pushing a branch", () => {
    const result = fixture({ preparing: true, tag: null, ciFailed: true })("3.8.0");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`develop CI failed at ${sha}`);
    expect(result.stderr).toContain("run 9, status=completed, conclusion=failure");
    expect(result.calls).not.toContain('"push"');
  });
  it("stops if develop changed while its pinned CI was being checked", () => {
    const result = fixture({ preparing: true, tag: null, developMoved: true })("3.8.0");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("develop changed while waiting for CI");
    expect(result.calls).not.toContain('"push"');
    expect(result.calls).not.toContain('"POST"');
  });
  it("checks develop CI in a dry run without pushing or creating a PR", () => {
    const result = fixture({ preparing: true, tag: null })("3.8.0", "--dry-run");
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toContain(`event=push&branch=develop&head_sha=${sha}`);
    expect(result.calls).not.toContain('"push"');
    expect(result.calls).not.toContain('"POST"');
  });
  it("refuses a dry run when develop CI failed", () => {
    const result = fixture({ preparing: true, tag: null, ciFailed: true })("3.8.0", "--dry-run");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("develop CI failed");
    expect(result.calls).not.toContain('"push"');
  });
  it("rejects a mismatched origin before any release or registry operation", () => {
    const result = fixture({ draft: false, wrongOrigin: true })("finalize");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("origin must match");
    expect(result.calls).not.toContain('"gh"');
    expect(result.calls).not.toContain('"docker"');
  });
  it("fails closed when the remote tag cannot be checked", () => {
    const result = fixture({ remoteError: true })("plan");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("network/authentication");
  });
});

describe("CI diagnostics", () => {
  it("blocks fixable critical findings and rejects missing scan results", () => {
    expect(
      scanFailures({
        Results: [
          {
            Vulnerabilities: [
              {
                VulnerabilityID: "CVE-critical",
                PkgName: "java",
                Severity: "CRITICAL",
                FixedVersion: "17.1",
              },
              { VulnerabilityID: "CVE-unfixed", PkgName: "os", Severity: "CRITICAL" },
              { VulnerabilityID: "CVE-high", PkgName: "os", Severity: "HIGH", FixedVersion: "1" },
            ],
          },
        ],
      })
    ).toEqual(["CVE-critical: java (fixed in 17.1)"]);
    expect(() => scanFailures({})).toThrow();
  });
  it("exports generated JSON reports but not EPUB files or symlinks", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epub-diagnostics-test-"));
    dirs.push(dir);
    const run = path.join(dir, "run");
    fs.mkdirSync(run);
    fs.writeFileSync(path.join(run, "report.json"), '{"success":false}');
    fs.writeFileSync(path.join(run, "book.epub"), "book");
    fs.symlinkSync(path.join(run, "report.json"), path.join(run, "link.json"));
    const previous = process.env.EPUB_E2E_ARTIFACT_DIR;
    process.env.EPUB_E2E_ARTIFACT_DIR = path.join(dir, "out");
    try {
      await saveDiagnostics(run, "local");
      expect(fs.readdirSync(path.join(dir, "out", "local", "run"))).toEqual(["report.json"]);
    } finally {
      if (previous === undefined) delete process.env.EPUB_E2E_ARTIFACT_DIR;
      else process.env.EPUB_E2E_ARTIFACT_DIR = previous;
    }
  });
});
