/**
 * The browser's compressor, handed to the engine's codec.
 *
 * The engine deliberately does not import a compression library, so this is
 * where the choice is made for the web build.
 */

import {
  decodeLog,
  encodeLog,
  fromBase64Url,
  fromJsonFile,
  outcomeOfMatch,
  replay,
  toBase64Url,
  type Compressor,
  type DomainEvent,
  type EventLog,
  type TournamentState,
} from "@bracketeer/engine";
import { deflateSync, inflateSync } from "fflate";

export const compressor: Compressor = {
  deflate: (bytes) => deflateSync(bytes, { level: 9 }),
  inflate: (bytes) => inflateSync(bytes),
};

export function encode(log: EventLog): string {
  return encodeLog(log, compressor);
}

/** Throws when the link is cut, or carries something that is not a tournament. */
export function decode(encoded: string) {
  const log = decodeLog(encoded, compressor);
  if (!isSound(log)) throw new Error("This link does not hold a tournament.");
  return log;
}

/** Reads an exported file. Throws, with words for the person, when it cannot be used. */
export function decodeFile(text: string) {
  const log = fromJsonFile(text);
  if (!isSound(log)) {
    throw new Error("This Bracketeer file is damaged, so it was not opened. Nothing else has changed.");
  }
  return log;
}

/**
 * The ids of undone events, for a link.
 *
 * A link only shows what is left, so somebody who has the undone event already
 * could not tell it was taken back. Runs of numbers, since one press of a button
 * can be many events: `[actor, first, last]`.
 */
export function encodeUndone(ids: Iterable<string>): string {
  const runs: [string, number, number][] = [];
  const parts = [...ids].map((id) => [id.slice(0, id.lastIndexOf(":")), Number(id.slice(id.lastIndexOf(":") + 1))] as const);
  for (const [actor, seq] of parts.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] < b[0] ? -1 : 1))) {
    const last = runs[runs.length - 1];
    if (last && last[0] === actor && seq === last[2] + 1) last[2] = seq;
    else runs.push([actor, seq, seq]);
  }
  if (runs.length === 0) return "";
  return toBase64Url(compressor.deflate(new TextEncoder().encode(JSON.stringify(runs))));
}

/** More than a tournament can undo, and few enough for a made-up link not to fill the memory. */
const MOST_UNDONE = 20_000;

/** Empty when the link carries none, or something else: a link opens without it. */
export function decodeUndone(encoded: string): string[] {
  const ids: string[] = [];
  try {
    const runs = JSON.parse(new TextDecoder().decode(compressor.inflate(fromBase64Url(encoded)))) as unknown[];
    for (const run of runs) {
      const [actor, first, last] = run as [unknown, number, number];
      if (!isText(actor) || !Number.isInteger(first) || !Number.isInteger(last)) continue;
      for (let seq = first; seq <= last && ids.length < MOST_UNDONE; seq += 1) ids.push(`${actor}:${seq}`);
    }
  } catch {
    return [];
  }
  return ids;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string";

function isSoundEvent(event: DomainEvent | null | undefined): boolean {
  if (!isObject(event) || !isText(event.type)) return false;
  switch (event.type) {
    case "tournament_created":
    case "tournament_renamed":
      return isText(event.name);
    case "entrant_added":
      return isObject(event.entrant) && isText(event.entrant.id) && isText(event.entrant.name) && isObject(event.entrant.meta);
    case "entrant_updated": {
      const patch: unknown = event.patch;
      return isObject(patch) && (patch.name === undefined || isText(patch.name)) && (patch.meta === undefined || isObject(patch.meta));
    }
    case "stage_started":
      return Array.isArray(event.entrantIds) && Array.isArray(event.groups);
    case "round_generated":
      return Array.isArray(event.matches) && event.matches.every((m) => isObject(m) && isText(m.id) && Array.isArray(m.sides) && m.sides.every(isObject));
    case "result_reported":
      return isObject(event.result);
    default:
      return true;
  }
}

/**
 * Reads every result by the rules, as the tables and ratings do. Throws when they
 * contradict each other: replaying alone only reads the ones somebody waits for.
 */
export function readResults(state: TournamentState): void {
  for (const match of state.matches) outcomeOfMatch(match, state.config.score);
}

/** Rules can contradict what was already recorded, and then there is no state to show. */
export function canReplay(log: EventLog): boolean {
  try {
    readResults(replay(log));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a log from outside — a link, a file, another device — can be used.
 *
 * The interface reads a log while it draws, so one that cannot be replayed would
 * leave an empty page instead of a message.
 */
export function isSound(log: EventLog): boolean {
  try {
    const numbers = log.every((e) => [e.seq, e.lamport, e.at].every(Number.isFinite));
    if (log.length === 0 || !numbers) return false;
    if (!log.every((e) => isText(e.id) && isText(e.actor) && isSoundEvent(e.event))) return false;
    readResults(replay(log));
    return true;
  } catch {
    return false;
  }
}
