/**
 * Scheduling: putting fixtures on a clock and in a place.
 *
 * Two constraints drive everything. A competitor cannot be in two places at
 * once, and a venue can only host what it has room for. Rounds are laid out in
 * order, and within a round fixtures fill the available slots.
 */

import type { ScheduleConfig, Venue } from "../domain/config.js";
import {
  fixturesOf,
  leadId,
  teamsOf,
  type EntrantId,
  type Match,
  type TournamentState,
} from "../domain/entities.js";
import type { DomainEvent } from "../events/types.js";

export interface ScheduledSlot {
  matchId: string;
  startsAt: string;
  venueId: string | null;
}

export interface ScheduleConflict {
  kind: "entrant_double_booked" | "venue_over_capacity";
  message: string;
  matchIds: string[];
}

function totalCapacity(venues: readonly Venue[]): number {
  return venues.reduce((sum, v) => sum + v.capacity, 0);
}

/** How many fixtures can run at once. */
function concurrency(config: ScheduleConfig): number {
  const capacity = totalCapacity(config.venues);
  if (config.concurrentMatches && config.concurrentMatches > 0) {
    // An explicit cap can restrict the available seats, but cannot add courts.
    // With no venues configured, fixtures can still run concurrently without court assignments.
    return capacity > 0 ? Math.min(config.concurrentMatches, capacity) : config.concurrentMatches;
  }
  return capacity > 0 ? capacity : 1;
}

/** Repeat each venue by its capacity, so assignment is a flat list of seats. */
function venueSeats(venues: readonly Venue[]): (string | null)[] {
  const seats: string[] = [];
  for (const venue of venues) {
    for (let i = 0; i < venue.capacity; i += 1) seats.push(venue.id);
  }
  return seats.length > 0 ? seats : [null];
}

function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

/**
 * Lay out a stage's fixtures.
 *
 * Fixtures are grouped by round and rounds run in order, because a knockout's
 * second round cannot start before its first has finished. Within a round,
 * fixtures are dealt into concurrent slots; when a round needs more slots than
 * exist, it spills into further waves and the round takes longer.
 *
 * A round is counted within its own bracket, so the final of a consolation can
 * carry the same number as the semi-finals that fill it, or a grand final a lower
 * one than the lower bracket it waits for. Whatever is still waiting for a fixture
 * comes after it, and after a break, as the next round does.
 */
export function planSchedule(
  matches: readonly Match[],
  config: ScheduleConfig,
  startsAt?: string | null,
): ScheduledSlot[] {
  const start = startsAt ?? config.startsAt;
  if (!start) return [];

  const perWave = Math.max(1, concurrency(config));
  const seats = venueSeats(config.venues);

  const byRound = new Map<number, Match[]>();
  // Partners are on the same court at the same time.
  const partners = new Map<string, Match[]>();
  for (const match of matches) {
    if (match.status === "bye" || match.status === "void") continue;
    const lead = leadId(match.id);
    if (lead !== match.id) {
      partners.set(lead, [...(partners.get(lead) ?? []), match]);
      continue;
    }
    const bucket = byRound.get(match.roundIndex) ?? [];
    bucket.push(match);
    byRound.set(match.roundIndex, bucket);
  }

  const slots: ScheduledSlot[] = [];
  let cursor = start;

  const unplaced = new Set([...byRound.values()].flat().map((match) => match.id));
  // The deciding match has its players named, so nothing in it says what it follows.
  const follows = (match: Match) =>
    match.id.endsWith("grand_final.r1.m0") ? match.id.replace(/r1\.m0$/, "r0.m0") : "";
  const waits = (match: Match) =>
    unplaced.has(follows(match)) ||
    match.sides.some(
      ({ source }) => source !== null && source.from !== "qualifier" && unplaced.has(source.matchId),
    );

  const place = (fixtures: readonly Match[]) => {
    for (let offset = 0; offset < fixtures.length; offset += perWave) {
      const wave = fixtures.slice(offset, offset + perWave);
      wave.forEach((match, i) => {
        for (const { id } of [match, ...(partners.get(match.id) ?? [])]) {
          slots.push({ matchId: id, startsAt: cursor, venueId: seats[i % seats.length] ?? null });
        }
      });
      cursor = addMinutes(cursor, config.matchDurationMinutes);
    }
    for (const match of fixtures) unplaced.delete(match.id);
    cursor = addMinutes(cursor, config.breakBetweenRoundsMinutes);
  };

  let left: Match[] = [];
  for (const roundIndex of [...byRound.keys()].sort((a, b) => a - b)) {
    left.push(...(byRound.get(roundIndex) ?? []).slice().sort((a, b) => a.order - b.order));
    for (;;) {
      const next = left.filter((match) => !waits(match));
      if (next.length === 0) break;
      left = left.filter(waits);
      place(next);
    }
  }
  // Fixtures that wait for each other cannot be put right here. They still get a time.
  if (left.length > 0) place(left);

  return slots;
}

/** Turn a plan into events the log can carry. */
export function scheduleEvents(slots: readonly ScheduledSlot[]): DomainEvent[] {
  return slots.map((slot) => ({
    type: "match_scheduled" as const,
    matchId: slot.matchId,
    scheduledAt: slot.startsAt,
    venueId: slot.venueId,
  }));
}

/**
 * Problems with the schedule as it currently stands.
 *
 * Reported rather than prevented: an organiser who deliberately double-books a
 * court knows something the engine does not, and should not be stopped.
 */
export function findConflicts(
  state: TournamentState,
  config: ScheduleConfig = state.config.schedule,
): ScheduleConflict[] {
  const conflicts: ScheduleConflict[] = [];
  const scheduled = state.matches.filter(
    (m) => m.scheduledAt !== null && m.status !== "void" && m.status !== "bye",
  );

  const byTime = new Map<string, Match[]>();
  for (const match of scheduled) {
    const bucket = byTime.get(match.scheduledAt as string) ?? [];
    bucket.push(match);
    byTime.set(match.scheduledAt as string, bucket);
  }

  for (const [time, fixtures] of byTime) {
    const seen = new Map<EntrantId, string>();
    for (const match of fixtures) {
      for (const side of match.sides) {
        if (!side.entrantId) continue;
        const previous = seen.get(side.entrantId);
        if (previous) {
          conflicts.push({
            kind: "entrant_double_booked",
            message: `${side.entrantId} is in two fixtures at ${time}`,
            matchIds: [previous, match.id],
          });
        } else {
          seen.set(side.entrantId, match.id);
        }
      }
    }

    const perVenue = new Map<string, string[]>();
    for (const match of fixtures) {
      if (!match.venueId) continue;
      const bucket = perVenue.get(match.venueId) ?? [];
      // Partners take up one court between them.
      if (!bucket.some((id) => leadId(id) === leadId(match.id))) bucket.push(match.id);
      perVenue.set(match.venueId, bucket);
    }

    for (const [venueId, matchIds] of perVenue) {
      const capacity = config.venues.find((v) => v.id === venueId)?.capacity ?? 1;
      if (matchIds.length > capacity) {
        conflicts.push({
          kind: "venue_over_capacity",
          message: `${venueId} has ${matchIds.length} fixtures at ${time} but room for ${capacity}`,
          matchIds,
        });
      }
    }
  }

  return conflicts;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Calendar export
 * ──────────────────────────────────────────────────────────────────────────── */

function icsTimestamp(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Escape the characters iCalendar treats specially, and fold long lines. */
function icsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n?|\n/g, "\\n");
}

/** Lines of at most 75 octets, never cutting a character (or an emoji) in two. */
function fold(line: string): string[] {
  const encoder = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const character of line) {
    const width = encoder.encode(character).length;
    if (size + width > 75) {
      out.push(current);
      current = " ";
      size = 1;
    }
    current += character;
    size += width;
  }
  out.push(current);
  return out;
}

/**
 * An iCalendar feed of the fixtures, so a season lands in whatever calendar
 * people already use rather than in a website they have to remember to check.
 */
export function toIcs(state: TournamentState, matches: readonly Match[] = fixturesOf(state)): string {
  const nameOf = (id: string | null): string =>
    state.entrants.find((e) => e.id === id)?.name ?? "TBD";

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bracketeer//EN",
    "CALSCALE:GREGORIAN",
    ...fold(`X-WR-CALNAME:${icsText(state.name)}`),
  ];

  const duration = state.config.schedule.matchDurationMinutes;

  for (const match of matches) {
    if (!match.scheduledAt || match.status === "void") continue;

    const title = teamsOf(state, match).map((team) => team.map(nameOf).join(" & ")).join(" v ");
    const venue = state.config.schedule.venues.find((v) => v.id === match.venueId);

    lines.push(
      "BEGIN:VEVENT",
      // Fixture ids repeat from one tournament to the next, and a calendar
      // replaces an event whose UID it already has.
      `UID:${match.id}.${state.seed}@bracketeer`,
      `DTSTAMP:${icsTimestamp(state.createdAt || match.scheduledAt)}`,
      `DTSTART:${icsTimestamp(match.scheduledAt)}`,
      `DTEND:${icsTimestamp(addMinutes(match.scheduledAt, duration))}`,
      ...fold(`SUMMARY:${icsText(title)}`),
      ...fold(`DESCRIPTION:${icsText([state.name, match.label ?? ""].filter(Boolean).join(" — "))}`),
    );
    if (venue) lines.push(...fold(`LOCATION:${icsText(venue.name)}`));
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  // iCalendar requires CRLF line endings.
  return `${lines.join("\r\n")}\r\n`;
}
