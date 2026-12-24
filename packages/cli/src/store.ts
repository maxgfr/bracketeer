/**
 * Where a tournament lives outside the browser.
 *
 * The browser keeps the log in `localStorage`; here it is a file. Same log, same
 * format as the app's export, so a tournament started in a conversation can be
 * finished on a phone and the other way round — that interchange is the reason
 * this exists at all, and the reason it writes `toJsonFile` rather than
 * something more convenient.
 */

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fromJsonFile, toJsonFile, type EventLog } from "@bracketeer/engine";

/** Overridable so a caller can keep tournaments beside a project. */
export function storeDir(): string {
  return process.env.BRACKETEER_HOME ?? join(homedir(), ".bracketeer");
}

export function pathFor(idOrPath: string): string {
  // Anything that looks like a path is one; a bare id lives in the store.
  if (idOrPath.includes("/") || idOrPath.endsWith(".json")) return resolve(idOrPath);
  return join(storeDir(), `${idOrPath}.json`);
}

export function load(idOrPath: string): EventLog {
  const file = pathFor(idOrPath);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(
      `No tournament at ${file}. Run \`bracketeer new\` first, or pass --file with a path.`,
    );
  }
  return fromJsonFile(text);
}

export function save(idOrPath: string, log: EventLog, flag: "w" | "wx" = "w"): string {
  const file = pathFor(idOrPath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, toJsonFile(log, new Date().toISOString()), { flag });
  return file;
}

/** Write a tournament that must not exist yet, unless `replace` says it may. */
export function saveNew(idOrPath: string, log: EventLog, replace: boolean): string {
  try {
    return save(idOrPath, log, replace ? "w" : "wx");
  } catch (cause) {
    // The same code when the folder it goes in is a plain file.
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST" || !existsSync(pathFor(idOrPath))) throw cause;
    throw new Error(`There is a tournament at ${pathFor(idOrPath)} already. Pass --force to replace it.`);
  }
}

/** A command takes milliseconds, so a lock this old was left by one that died. */
const LOCK_IS_STALE_MS = 5_000;

/**
 * Read, change and write a tournament with nobody else in between.
 *
 * Commands can run at the same moment, and the last one to write would silently
 * drop what the others had just recorded.
 */
export function change<T extends { log: EventLog }>(idOrPath: string, run: (log: EventLog) => T): T {
  const lock = `${pathFor(idOrPath)}.lock`;
  const held = takeLock(lock);
  try {
    const before = load(idOrPath);
    const outcome = run(before);
    if (outcome.log !== before) save(idOrPath, outcome.log);
    return outcome;
  } finally {
    if (held) rmSync(lock, { force: true });
  }
}

/** False where no lock can be made, which must not stop anybody from recording a score. */
function takeLock(lock: string): boolean {
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      return true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > LOCK_IS_STALE_MS) rmSync(lock, { force: true });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") return false;
      continue; // It has just been released.
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

export interface StoredSummary {
  id: string;
  file: string;
  updatedAt: string;
}

export function list(): StoredSummary[] {
  let names: string[];
  try {
    names = readdirSync(storeDir());
  } catch {
    return [];
  }

  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = join(storeDir(), name);
      return {
        id: name.replace(/\.json$/, ""),
        file,
        updatedAt: statSync(file).mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/**
 * A short, unambiguous id.
 *
 * The alphabet drops `l` and `1` and `0`, because these get read aloud across a
 * sports hall and written on a whiteboard.
 */
export function randomId(length = 10): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
  const values = new Uint8Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (v) => alphabet[v % alphabet.length]).join("");
}

export function randomSeed(): number {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return values[0] ?? 1;
}
