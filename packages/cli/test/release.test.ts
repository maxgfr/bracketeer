import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../../scripts/undo-unpublished-tag.sh", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repository whose release 0.3.3 was just tagged and pushed, and a registry
 * that gives `answers` in turn, then the last one again.
 */
function failedRelease(answers: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "bracketeer-release-"));
  dirs.push(dir);
  const work = join(dir, "work");
  const bin = join(dir, "bin");
  mkdirSync(join(work, "packages/cli"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(dir, "answers"), `${answers.join("\n")}\n`);
  const curl = join(bin, "curl");
  writeFileSync(
    curl,
    `#!/bin/bash
answer="$(head -n 1 "${dir}/answers")"
[ "$(wc -l < "${dir}/answers")" -gt 1 ] && { tail -n +2 "${dir}/answers" > "${dir}/rest"; mv "${dir}/rest" "${dir}/answers"; }
[ "$answer" = down ] && exit 6
printf '%s' "$answer"
`,
  );
  chmodSync(curl, 0o755);
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    UNDO_WAIT: "0",
  };
  const author = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
  const git = (...args: string[]) => execFileSync("git", args, { cwd: work, env, encoding: "utf8", stdio: "pipe" }).trim();
  const release = (version: string) => {
    writeFileSync(join(work, "packages/cli/package.json"), JSON.stringify({ version }));
    git("add", ".");
    git(...author, "commit", "-qm", `chore(release): ${version} [skip ci]`);
    git("tag", `v${version}`);
  };
  git("init", "-q", "-b", "main");
  release("0.3.2");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")], { env });
  git("remote", "add", "origin", join(dir, "origin.git"));
  const startedFrom = git("rev-parse", "HEAD");
  release("0.3.3");
  git("push", "-q", "origin", "main", "--tags");
  return {
    git,
    undo: (from = startedFrom) => {
      const { status, stdout, stderr } = spawnSync(SCRIPT, [from], { cwd: work, env, encoding: "utf8" });
      return { status, output: stdout + stderr };
    },
    tags: () => git("ls-remote", "--tags", "origin").match(/v[\d.]+$/gm),
    version: () => {
      git("fetch", "-q", "origin", "main");
      return (JSON.parse(git("show", "origin/main:packages/cli/package.json")) as { version: string }).version;
    },
  };
}

describe("undoing a release that never reached npm", () => {
  it("removes the tag and puts the version back when npm does not have it", () => {
    const repo = failedRelease(["404"]);
    expect(repo.undo()).toMatchObject({ status: 0 });
    expect(repo.tags()).toEqual(["v0.3.2"]);
    expect(repo.version()).toBe("0.3.2");
  });

  it.each([["down"], ["503"], ["429"]])("keeps the tag when npm gives no clear answer (%s)", (answer) => {
    const repo = failedRelease(["404", answer]);
    const { status, output } = repo.undo();
    expect(status).toBe(1);
    expect(output).toContain("Cannot tell whether npm has 0.3.3");
    expect(repo.tags()).toEqual(["v0.3.2", "v0.3.3"]);
    expect(repo.version()).toBe("0.3.3");
  });

  it("keeps the tag of a version npm takes a moment to show", () => {
    const repo = failedRelease(["404", "404", "200"]);
    expect(repo.undo().output).toContain("the tag is correct and stays");
    expect(repo.tags()).toEqual(["v0.3.2", "v0.3.3"]);
  });

  it("leaves alone a tag that was there before the run", () => {
    const repo = failedRelease(["404"]);
    expect(repo.undo(repo.git("rev-parse", "HEAD")).output).toContain("was there before this run");
    expect(repo.tags()).toEqual(["v0.3.2", "v0.3.3"]);
  });

  it("is what the workflow runs, with the commit it started from", () => {
    const workflow = readFileSync(fileURLToPath(new URL("../../../.github/workflows/release.yml", import.meta.url)), "utf8");
    expect(workflow).toContain('run: scripts/undo-unpublished-tag.sh "$GITHUB_SHA"');
  });
});
