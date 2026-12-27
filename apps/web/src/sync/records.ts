/**
 * A tournament as devices share it: one record each, made of its events, of the
 * ids of those that were undone, and of whether it only came from a watch link.
 *
 * The rest stays on its device: the name, the count and the date of the list are
 * worked out from the events, or say when it was last opened here; the identity
 * of the device; the key of the organiser links; the appearance.
 */

import {
  replay,
  sortLog,
  type DomainEvent,
  type EventEnvelope,
  type EventLog,
  type Match,
  type TournamentState,
} from "@bracketeer/engine";
import { canReplay, isSound } from "../lib/codec.js";
import { contentOf, highestSeq, publicOf, type StoredTournamentData } from "../lib/storage.js";

export interface TournamentRecord {
  log: EventLog;
  /** In alphabetical order; left out when there are none. */
  undone?: string[];
  /** This copy came from a watch link, on every device that has it. */
  watching?: true;
  /** This copy came back from a link after it was removed: the others may know more. */
  fromLink?: true;
}

const PREFIX = "tournament/";
export const keyOf = (id: string): string => PREFIX + id;
export const idOf = (key: string): string => key.slice(PREFIX.length);
export const isKnown = (key: string): boolean => key.startsWith(PREFIX) && key.length > PREFIX.length;

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");

/** What is stored, as it is shared. What makes no sense is given as it is: `isReadable` says so. */
export function toRecord({ log, undone, watching, fromLink }: StoredTournamentData): unknown {
  return {
    log: Array.isArray(log) && log.every((e) => typeof e === "object" && e !== null) ? sortLog(log as EventLog) : log,
    ...(isTexts(undone)
      ? undone.length > 0 && { undone: [...new Set(undone)].sort() }
      : undone !== undefined && { undone }),
    ...(watching ? { watching: true } : {}),
    ...(fromLink ? { fromLink: true } : {}),
  };
}

/**
 * Whether this version can show it. The page reads a tournament while it draws, so
 * one that cannot be worked out would stop it. A field from a later version counts
 * too: it would be lost at the next writing.
 */
export function isReadable(value: unknown): value is TournamentRecord {
  if (typeof value !== "object" || value === null) return false;
  const { log, undone, watching, fromLink, ...unknown } = value as Record<string, unknown>;
  return (
    Object.keys(unknown).length === 0 &&
    (undone === undefined || isTexts(undone)) &&
    (watching === undefined || watching === true) &&
    (fromLink === undefined || fromLink === true) &&
    Array.isArray(log) &&
    isSound(log as EventLog)
  );
}

export function labelOf(value: unknown): string | undefined {
  if (!isReadable(value)) return undefined;
  let name = "";
  for (const { event } of value.log) {
    if (event.type === "tournament_created" || event.type === "tournament_renamed") name = event.name;
  }
  return name || "Untitled";
}

/** When it was last changed: what happened last, not when it was last opened. */
export const dateOf = (value: unknown): number =>
  isReadable(value)
    ? value.log.reduce((latest, e) => Math.max(latest, e.at), 0)
    : // Written by a later version: the more recent of the two. It is then left alone here.
      Number.MAX_SAFE_INTEGER / 2;

/**
 * Every event of two copies of one tournament. `theirs` keeps its numbers.
 *
 * A browser profile copied from one computer to another makes two devices with one
 * identity, which give the same number to different events: ours then takes the next
 * free one. A watch copy holds the same events with less in them: the one that has
 * more stays.
 */
function joinLogs(mine: EventLog, theirs: EventLog, without: ReadonlySet<string>): EventEnvelope[] {
  const byId = new Map(theirs.filter((e) => !without.has(e.id)).map((e) => [e.id, e]));
  const known = new Set(theirs.map(contentOf));
  const clashes: EventEnvelope[] = [];
  for (const envelope of mine) {
    if (without.has(envelope.id) || known.has(contentOf(envelope))) continue;
    const there = byId.get(envelope.id);
    if (!there) byId.set(envelope.id, envelope);
    else if (publicOf(there) !== publicOf(envelope)) clashes.push(envelope);
    else if (contentOf(envelope).length > contentOf(there).length) byId.set(envelope.id, envelope);
  }
  for (const envelope of clashes) {
    const seq = highestSeq([...byId.values()], envelope.actor, without) + 1;
    const id = `${envelope.actor}:${seq}`;
    byId.set(id, { ...envelope, id, seq });
  }
  return sortLog([...byId.values()]);
}

const creationOf = (record: TournamentRecord) => {
  const first = record.log.find((e) => e.event.type === "tournament_created");
  return first && publicOf(first);
};

/** It came from a link, and may hold less than the tournament that is run elsewhere. */
const isPartial = (record: TournamentRecord): boolean => (record.watching ?? record.fromLink) === true;

/**
 * Rules changed since, as a watch link tells them, say nothing of the private columns.
 * Followed as they are, they would take those away from the tournament that is run.
 */
function withPrivateFields(record: TournamentRecord, run: TournamentRecord): TournamentRecord {
  if (!record.watching || run.watching) return record;
  const known = new Set(run.log.map((e) => e.id));
  const hidden = replay(run.log).config.entrantFields.filter((field) => field.private);
  const log = record.log.map((envelope) => {
    const { event } = envelope;
    if (event.type !== "config_replaced" || known.has(envelope.id)) return envelope;
    const { entrantFields } = event.config;
    const fields = entrantFields ?? [];
    const missing = hidden.filter(({ key }) => !fields.some((field) => field.key === key));
    return { ...envelope, event: { ...event, config: { ...event.config, entrantFields: [...fields, ...missing] } } };
  });
  return { ...record, log };
}

const seatsOf = (match: Match) => match.sides.map((side) => side.entrantId);

/** What an event settles, by name. Two sides that settle the same thing cannot both be followed. */
function settledBy(event: DomainEvent): string[] {
  switch (event.type) {
    case "tournament_created":
      return [];
    case "tournament_renamed":
      return ["name"];
    case "config_replaced":
      return ["config"];
    case "entrant_added":
      return [`entrant ${event.entrant.id}`];
    case "entrant_removed":
      return [`entrant ${event.id}`];
    case "entrant_status_changed":
      return [`status ${event.id}`];
    case "entrant_updated":
      return Object.entries(event.patch).flatMap(([field, value]) =>
        field === "meta"
          ? Object.keys(value as object).map((key) => `meta ${key} ${event.id}`)
          : [`${field} ${event.id}`],
      );
    case "stage_started":
    case "round_generated":
    case "round_discarded":
      return ["draw"];
    case "match_scheduled":
      return [`time ${event.matchId}`];
    default:
      return [`match ${event.matchId}`];
  }
}

/** Everything `settledBy` names, as it is in a tournament. */
function settledIn(state: TournamentState): Map<string, unknown> {
  const settled = new Map<string, unknown>([
    ["name", state.name],
    ["config", state.config],
    [
      "draw",
      [
        state.stages,
        state.matches.map((m) => [m.id, m.sides.map((side) => side.source ?? side.entrantId)]),
      ],
    ],
  ]);
  for (const { id, meta, ...fields } of state.entrants) {
    settled.set(`entrant ${id}`, true);
    for (const [field, value] of Object.entries(fields)) settled.set(`${field} ${id}`, value);
    for (const [key, value] of Object.entries(meta)) settled.set(`meta ${key} ${id}`, value);
  }
  for (const match of state.matches) {
    settled.set(`time ${match.id}`, [match.scheduledAt, match.venueId]);
    settled.set(`match ${match.id}`, [match.result, match.status === "void", match.result && seatsOf(match)]);
  }
  return settled;
}

/** What an event was worked out from, on the side that made it. */
function basisOf(event: DomainEvent, state: TournamentState, sameScoring: boolean): string[] {
  switch (event.type) {
    case "stage_started":
    case "round_generated":
    case "round_discarded":
      return [
        "config",
        ...state.entrants.flatMap(({ id }) => [`entrant ${id}`, `status ${id}`]),
        ...state.matches.filter((m) => m.result).map((m) => `match ${m.id}`),
      ];
    case "entrant_updated":
    case "entrant_status_changed":
      return [`entrant ${event.id}`];
    case "result_reported":
      return sameScoring ? [] : ["config"];
    default:
      return [];
  }
}

/**
 * Whether the events of both sides, put together, say what each side saw: what one
 * did must not depend on what the other did. Every score then belongs to the players
 * who made it, and nothing that one side settled is lost in silence.
 */
function agree(
  sides: readonly { log: EventLog; did: readonly DomainEvent[] }[],
  joined: EventLog,
): boolean {
  const together = replay(joined);
  const after = settledIn(together);
  const states = sides.map(({ log }) => replay(log));
  const sameScoring = states.every((state) => same(state.config.score, states[0]?.config.score));
  const settled = sides.map(({ did }) => new Set(did.flatMap(settledBy)));
  const scoredBySome = together.matches.every(
    (match) =>
      !match.result ||
      states.some((state) =>
        state.matches.some(
          (m) => m.id === match.id && same(m.result, match.result) && same(seatsOf(m), seatsOf(match)),
        ),
      ),
  );
  return (
    scoredBySome &&
    sides.every(({ did }, i) => {
      const state = states[i] as TournamentState;
      const here = settledIn(state);
      const other = settled[1 - i] as Set<string>;
      return (
        [...(settled[i] as Set<string>)].every((name) => same(here.get(name), after.get(name))) &&
        !did.some((event) => basisOf(event, state, sameScoring).some((name) => other.has(name)))
      );
    })
  );
}

/**
 * One tournament changed on two devices: every event of both, but those one of them
 * undid. `undefined` when what one did depends on what the other did (`agree`), when
 * one put an earlier version back, or when they are two tournaments under one id: one
 * version shows, and the other is set aside whole.
 */
export function mergeRecord(base: unknown, here: unknown, there: unknown): TournamentRecord | undefined {
  if (!isReadable(here) || !isReadable(there)) return undefined;
  // Two tournaments that got one id are no versions of each other.
  if (creationOf(here) !== creationOf(there)) return undefined;
  const [mine, theirs] = [withPrivateFields(here, there), withPrivateFields(there, here)];
  const before = new Set(isReadable(base) ? base.undone : []);
  // A link may be older than the undoing: it puts nothing back.
  const live = new Set([mine, theirs].filter((side) => !isPartial(side)).flatMap((side) => side.log.map((e) => e.id)));
  const undone = [...new Set([...(mine.undone ?? []), ...(theirs.undone ?? [])])]
    // Undone when both started, and there now: an older version was put back.
    .filter((id) => !(before.has(id) && live.has(id)))
    .sort();
  const without = new Set(undone);

  const [ours, others] = [mine, theirs].map((side) => new Set(side.log.map(publicOf))) as [Set<string>, Set<string>];
  // Gone from one side though nobody undid it: that side took the whole of an earlier version.
  const replacedIn = (side: TournamentRecord, events: Set<string>) =>
    !isPartial(side) &&
    isReadable(base) &&
    base.log.some((e) => !events.has(publicOf(e)) && !side.undone?.includes(e.id));
  if (replacedIn(mine, ours) || replacedIn(theirs, others)) return undefined;

  /** What a side did: the events that only it has, and those that only it undid. */
  const didBy = (side: TournamentRecord, other: TournamentRecord, events: Set<string>, others: Set<string>) =>
    [
      ...side.log.filter((e) => !others.has(publicOf(e)) && !without.has(e.id)),
      ...other.log.filter((e) => !events.has(publicOf(e)) && without.has(e.id) && side.undone?.includes(e.id)),
    ].map((e) => e.event);

  const log = joinLogs(mine.log, theirs.log, without);
  if (!canReplay(log)) return undefined;
  const sides = [
    { log: mine.log, did: didBy(mine, theirs, ours, others) },
    { log: theirs.log, did: didBy(theirs, mine, others, ours) },
  ];
  if (!agree(sides, log)) return undefined;
  return {
    log,
    ...(undone.length > 0 ? { undone } : {}),
    ...(isPartial(mine) && isPartial(theirs)
      ? mine.watching && theirs.watching
        ? { watching: true as const }
        : { fromLink: true as const }
      : {}),
  };
}

/**
 * Whether `copy` tells less than the tournament that is here: it came from a link.
 * That is no edit, and it must not take away the private fields, nor what was played
 * since the link was made.
 */
export function tellsLess(copy: TournamentRecord, here: TournamentRecord): boolean {
  if (isPartial(copy)) {
    const events = new Set(copy.log.map(publicOf));
    if (!isPartial(here) || here.log.some((e) => !events.has(publicOf(e)) && !copy.undone?.includes(e.id))) return true;
  }
  const byId = new Map(here.log.map((e) => [e.id, e]));
  return copy.log.some((e) => {
    const mine = byId.get(e.id);
    return mine !== undefined && publicOf(mine) === publicOf(e) && contentOf(mine).length > contentOf(e).length;
  });
}

/** By value, whatever the order of the fields. A field that holds `undefined` counts as none. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [mine, theirs] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const fields = (of: Record<string, unknown>) => Object.keys(of).filter((key) => of[key] !== undefined);
  const keys = fields(mine);
  return keys.length === fields(theirs).length && keys.every((key) => same(mine[key], theirs[key]));
}
