/**
 * The browser's compressor, handed to the engine's codec.
 *
 * The engine deliberately does not import a compression library, so this is
 * where the choice is made for the web build.
 */

import {
  decodeLog,
  encodeLog,
  fromJsonFile,
  replay,
  type Compressor,
  type DomainEvent,
  type EventLog,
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
    replay(log);
    return true;
  } catch {
    return false;
  }
}
