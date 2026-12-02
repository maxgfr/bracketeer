#!/usr/bin/env node
/**
 * Pin the skill to the release being cut.
 *
 * SKILL.md tells an agent how to run the CLI when it is not installed, and that
 * line names an exact version rather than `@latest`: an agent should run the
 * release this skill was written against, not whatever the registry serves on
 * the day. semantic-release runs this in `prepare`, after the new version is
 * known and before the release commit, so the pin moves with every release and
 * `packages/cli/test/skill.test.ts` fails if it ever drifts.
 *
 *   node scripts/sync-skill-version.mjs <version> [path/to/SKILL.md]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [version, target = resolve(root, "skills/bracketeer/SKILL.md")] = process.argv.slice(2);

if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Expected an exact version such as 1.2.3, got "${version ?? ""}".`);
  process.exit(1);
}

const pin = /bracketeer-cli@[^\s`"']+/g;
const before = readFileSync(target, "utf8");

// A skill reworded so that it no longer carries the pin would otherwise be
// released with nothing to update, and nobody would notice.
if (!before.match(pin)) {
  console.error(`No bracketeer-cli@<version> pin found in ${target}.`);
  process.exit(1);
}

writeFileSync(target, before.replace(pin, `bracketeer-cli@${version}`));
console.log(`Pinned ${target} to bracketeer-cli@${version}.`);
