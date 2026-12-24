/**
 * Commands: the API the application drives the engine through.
 *
 * Everything here returns *events* rather than mutating anything. The caller
 * appends them to the log, and the new state falls out of replay. That is what
 * keeps a change made on a phone at the far end of a hall identical to the same
 * change made on the organiser's laptop.
 */

import type { StageConfig, TournamentConfigInput } from "../domain/config.js";
import type {
  Entrant,
  EntrantId,
  Group,
  Match,
  MatchResult,
  StageId,
  TournamentState,
} from "../domain/entities.js";
import { activeEntrants, lanesOf, matchesOfStage } from "../domain/entities.js";
import { stateAfter } from "../events/reducer.js";
import type { DomainEvent } from "../events/types.js";
import {
  buildDoubleElimination,
  buildSingleElimination,
  grandFinalResetMatch,
} from "../formats/elimination.js";
import { allocateGroups, selectQualifiers } from "../formats/groups.js";
import { buildRoundRobin } from "../formats/roundRobin.js";
import { buildStepladder, buildPagePlayoff } from "../formats/stepladder.js";
import { buildSwissRound, defaultSwissRounds } from "../formats/swiss.js";
import { buildHistory } from "../pairing/history.js";
import { computeRatings, ratingValues } from "../rating/index.js";
import { outcomeOfMatch } from "../scoring/normalize.js";
import { accelerationBonus } from "../standings/initial.js";
import { computeStandings, groupStandings, stageStandings, type StandingRow } from "../standings/index.js";
import { createRng, seedFromString } from "../util/rng.js";

/* ────────────────────────────────────────────────────────────────────────────
 * Setup
 * ──────────────────────────────────────────────────────────────────────────── */

export function createTournament(input: {
  name: string;
  config: TournamentConfigInput;
  seed: number;
  createdAt: string;
}): DomainEvent {
  return {
    type: "tournament_created",
    name: input.name,
    config: input.config,
    seed: input.seed,
    createdAt: input.createdAt,
  };
}

export function addEntrant(entrant: Partial<Entrant> & { id: EntrantId; name: string }): DomainEvent {
  return {
    type: "entrant_added",
    entrant: {
      seed: null,
      members: [],
      meta: {},
      status: "active",
      rating: null,
      ...entrant,
    },
  };
}

export function reportResult(matchId: string, result: MatchResult): DomainEvent {
  return { type: "result_reported", matchId, result };
}

/**
 * Record a result, correct one, or take one away with `null`.
 *
 * Correcting a semi-final can send somebody else to the final. If the final was
 * already played, its score belongs to the people who played it, so it is cleared
 * rather than handed to whoever takes their place — and so is every score that
 * depended on it. These are events like any other: the same on every device, and
 * undone together with the correction.
 */
export function recordResult(
  state: TournamentState,
  matchId: string,
  result: MatchResult | null,
): DomainEvent[] {
  // Partners share the score.
  const lane = new Set([matchId, ...lanesOf(state, matchId).map((m) => m.id)]);
  const events = [...lane].map(
    (id): DomainEvent => (result ? reportResult(id, result) : { type: "result_cleared", matchId: id }),
  );
  const before = new Map(state.matches.map((m) => [m.id, m]));
  const sameSides = (a: Match | undefined, b: Match | undefined) =>
    a?.sides.every((side, i) => side.entrantId === b?.sides[i]?.entrantId) ?? false;

  let after = stateAfter(state, events);
  for (;;) {
    const stale = after.matches.filter(
      (m) => !lane.has(m.id) && m.result !== null && !sameSides(before.get(m.id), m),
    );
    if (stale.length === 0) break;
    const cleared = stale.map((m): DomainEvent => ({ type: "result_cleared", matchId: m.id }));
    events.push(...cleared);
    after = stateAfter(after, cleared);
  }

  return [...events, ...resetEvents(state, after, before.get(matchId)?.stageId)];
}

/**
 * The deciding match of a double elimination is added with its two players named,
 * not wired to the grand final, so a correction has to be carried to it.
 */
function resetEvents(before: TournamentState, after: TournamentState, stageId: StageId | undefined): DomainEvent[] {
  if (!stageId) return [];
  const reset = matchesOfStage(after, stageId).find((m) => m.id.endsWith("grand_final.r1.m0"));
  if (!reset) return [];

  const wanted = (state: TournamentState): (EntrantId | null)[] | null => {
    const final = matchesOfStage(state, stageId).find((m) => m.id.endsWith("grand_final.r0.m0"));
    if (!final || final.status !== "complete") return null;
    if (outcomeOfMatch(final, state.config.score)?.winner !== 1) return null;
    return [final.sides[1]?.entrantId ?? null, final.sides[0]?.entrantId ?? null];
  };
  const was = wanted(before);
  const now = wanted(after);
  if (was?.join() === now?.join()) return [];

  const matchId = reset.id;
  const events: DomainEvent[] = reset.result ? [{ type: "result_cleared", matchId }] : [];
  if (now) {
    if (reset.status === "void") events.push({ type: "match_restored", matchId });
    events.push({ type: "match_sides_overridden", matchId, entrantIds: now });
  } else if (reset.status !== "void") {
    events.push({ type: "match_voided", matchId, reason: "The grand final was corrected." });
  }
  return events;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Stage lifecycle
 * ──────────────────────────────────────────────────────────────────────────── */

/** A stage's own random stream, so one stage's draws cannot shift another's. */
function stageRng(state: TournamentState, stageId: StageId, salt = "") {
  return createRng(seedFromString(`${state.seed}:${stageId}:${salt}`));
}

function stageConfigOf(state: TournamentState, stageId: StageId): StageConfig | undefined {
  return state.config.stages.find((s) => s.id === stageId);
}

/** Entrants in seeded order: explicit seeds first, then entry order. */
function seededEntrants(state: TournamentState): EntrantId[] {
  return activeEntrants(state)
    .slice()
    .sort((a, b) => {
      if (a.seed !== null && b.seed !== null) return a.seed - b.seed;
      if (a.seed !== null) return -1;
      if (b.seed !== null) return 1;
      return 0;
    })
    .map((e) => e.id);
}

/**
 * Who enters a stage: the whole field for the first one, and whoever came
 * through the previous stage for the rest.
 */
export function entrantsForStage(state: TournamentState, stageId: StageId): EntrantId[] {
  const index = state.config.stages.findIndex((s) => s.id === stageId);
  if (index <= 0) return seededEntrants(state);

  const previous = state.config.stages[index - 1];
  if (!previous) return seededEntrants(state);
  return qualifiersFrom(state, previous.id);
}

/** The entrants a completed stage sends forward, in finishing order. Whoever left gives their place to the next. */
export function qualifiersFrom(state: TournamentState, stageId: StageId): EntrantId[] {
  const config = stageConfigOf(state, stageId);
  const runtime = state.stages.find((s) => s.id === stageId);
  if (!config || !runtime) return [];

  const ratings = ratingValues(computeRatings(state));
  const active = new Set(activeEntrants(state).map((e) => e.id));
  const stillIn = (rows: readonly StandingRow[]) =>
    rows.map((r) => r.entrantId).filter((id) => active.has(id));

  const ordered = stillIn(stageStandings(state, stageId, { ratings }));
  if (config.kind === "groups" && runtime.groups.length > 0) {
    const rankings = runtime.groups.map((group) => ({
      groupId: group.id,
      ordered: stillIn(groupStandings(state, stageId, group.id, { ratings })),
    }));
    return selectQualifiers(
      rankings,
      {
        perGroup: config.qualification.perGroup,
        bestOfRest: config.qualification.bestOfRest,
        total: config.qualification.count,
      },
      ordered,
    );
  }

  const limit = config.qualification.count;
  return limit && limit > 0 ? ordered.slice(0, limit) : ordered;
}

/** Group the built fixtures by round, so each round is its own event. */
function roundEvents(stageId: StageId, matches: readonly Match[]): DomainEvent[] {
  const byRound = new Map<number, Match[]>();
  for (const match of matches) {
    const bucket = byRound.get(match.roundIndex) ?? [];
    bucket.push(match);
    byRound.set(match.roundIndex, bucket);
  }

  return [...byRound.keys()]
    .sort((a, b) => a - b)
    .map((roundIndex) => ({
      type: "round_generated" as const,
      stageId,
      roundIndex,
      matches: byRound.get(roundIndex) ?? [],
    }));
}

function buildStageMatches(
  state: TournamentState,
  config: StageConfig,
  entrantIds: readonly EntrantId[],
  groups: readonly Group[],
  /**
   * Set when building one group's fixtures. It must reach the builders rather
   * than being patched onto the ids afterwards: a bracket wires each empty slot
   * to the fixture that fills it, and rewriting the match id without rewriting
   * those references leaves every later fixture pointing at an id that does not
   * exist. They then resolve to nobody, and the engine correctly retires them —
   * so a pool would silently play its first round and stop.
   */
  groupId: string | null = null,
): Match[] {
  const stageId = config.id;
  const rng = stageRng(state, stageId, "draw");
  const hasHomeSide = state.config.match.hasHomeSide;

  // Seeding by rating is an ordering decision, not a bracket-shape one: sort the
  // field here and the fold downstream needs to know nothing about ratings.
  if (
    (config.kind === "single_elimination" || config.kind === "double_elimination") &&
    config.seeding.method === "by_rating"
  ) {
    const ratings = ratingValues(computeRatings(state));
    entrantIds = entrantIds
      .slice()
      .sort((a, b) => (ratings.get(b) ?? 0) - (ratings.get(a) ?? 0));
  }

  switch (config.kind) {
    case "stepladder":
      return buildStepladder({
        stageId,
        entrantIds,
        rungs: config.rungs,
        hasHomeSide,
        groupId,
      });

    case "page_playoff":
      return buildPagePlayoff({ stageId, entrantIds, hasHomeSide, groupId });

    case "single_elimination":
      return buildSingleElimination({
        stageId,
        entrantIds,
        seeding: config.seeding,
        consolation: config.consolation,
        rng,
        hasHomeSide,
        groupId,
      });

    case "double_elimination":
      return buildDoubleElimination({
        stageId,
        entrantIds,
        seeding: config.seeding,
        consolation: config.consolation,
        grandFinalReset: config.grandFinalReset,
        playGrandFinal: config.playGrandFinal,
        rng,
        hasHomeSide,
        groupId,
      });

    case "round_robin":
      return buildRoundRobin({
        stageId,
        entrantIds,
        legs: config.legs,
        mirrorLegs: config.mirrorLegs,
        hasHomeSide,
        groupId,
      });

    case "swiss":
    case "ladder":
      // Both produce fixtures as they go: a Swiss pairing depends on results so
      // far, and a ladder on who challenges whom.
      return [];

    case "groups":
      return groups.flatMap((group) => {
        const inner = { ...config.inner, id: stageId } as StageConfig;
        return buildStageMatches(state, inner, group.entrantIds, [], group.id);
      });
  }
}

/**
 * Open a stage: work out who is in it, split it into groups if it has any, and
 * lay out whatever fixtures can be known in advance.
 */
export function startStage(state: TournamentState, stageId: StageId): DomainEvent[] {
  const config = stageConfigOf(state, stageId);
  if (!config) return [];
  if (state.stages.some((s) => s.id === stageId && s.started)) return [];

  const entrantIds = entrantsForStage(state, stageId);
  if (entrantIds.length === 0) return [];

  const groups: Group[] =
    config.kind === "groups"
      ? allocateGroups(entrantIds, {
          groupCount: config.groupCount,
          groupSize: config.groupSize,
          distribution: config.distribution,
          rng: stageRng(state, stageId, "groups"),
        })
      : [];

  const started: DomainEvent = { type: "stage_started", stageId, entrantIds, groups };

  if (config.kind === "swiss") {
    // A Swiss stage needs its first round drawn now; the rest follow results.
    return [started, ...swissRoundEvents(state, config, entrantIds, groups, 0)];
  }

  return [started, ...roundEvents(stageId, buildStageMatches(state, config, entrantIds, groups))];
}

function swissRoundEvents(
  state: TournamentState,
  config: StageConfig,
  entrantIds: readonly EntrantId[],
  groups: readonly Group[],
  roundIndex: number,
): DomainEvent[] {
  const stageId = config.id;
  const ratings = ratingValues(computeRatings(state));
  const pairing = config.pairing ?? state.config.pairing;
  const meta = new Map(state.entrants.map((e) => [e.id, e.meta]));
  const { entrant } = state.config;
  // Somebody can leave between two rounds, and come back.
  const active = new Set(activeEntrants(state).map((e) => e.id));

  const build = (ids: readonly EntrantId[], groupId: string | null): Match[] => {
    const relevant = matchesOfStage(state, stageId).filter(
      (m) => (groupId === null ? true : m.groupId === groupId),
    );
    const base = new Map(
      computeStandings(state, relevant, ids, { ratings }).map((row) => [
        row.entrantId,
        row.record.competitionPoints,
      ]),
    );

    // Accelerated pairings add virtual points for the opening rounds only, so
    // the strong half of a large field meets itself immediately. They shape the
    // draw and never reach the table.
    const points =
      config.kind === "swiss"
        ? accelerationBonus(ids, base, ratings, config.accelerated, roundIndex)
        : base;

    return buildSwissRound({
      stageId,
      roundIndex,
      entrantIds: ids.filter((id) => active.has(id)),
      sidesPerMatch: state.config.match.sidesPerMatch,
      pairing,
      history: buildHistory(relevant),
      points,
      ratings,
      meta,
      rng: stageRng(state, stageId, `round${roundIndex}`),
      hasHomeSide: state.config.match.hasHomeSide,
      groupId,
      teams:
        entrant.kind === "drawn_team"
          ? {
              size: entrant.teamSize,
              drawnAmong: ids,
              kept: entrant.redrawEachRound ? null : stageRng(state, stageId, `partners${groupId ?? ""}`),
            }
          : undefined,
    }).matches;
  };

  const matches =
    groups.length > 0
      ? groups.flatMap((group) =>
          build(group.entrantIds, group.id).map((match) => ({
            ...match,
            id: match.id.replace(`${stageId}.`, `${stageId}.${group.id}.`),
          })),
        )
      : build(entrantIds, null);

  return matches.length > 0 ? [{ type: "round_generated", stageId, roundIndex, matches }] : [];
}

/** How many rounds a Swiss stage should run. */
export function swissRoundTarget(config: StageConfig, entrantCount: number): number {
  if (config.kind !== "swiss") return 0;
  return config.rounds ?? defaultSwissRounds(entrantCount);
}

/** Every fixture in a stage that is still waiting to be played. */
export function outstandingMatches(state: TournamentState, stageId: StageId): Match[] {
  return matchesOfStage(state, stageId).filter(
    (m) => m.status === "ready" || m.status === "pending",
  );
}

/**
 * Move a stage on: draw the next Swiss round, or add the deciding match a
 * double elimination has just earned. Returns nothing when there is nothing to
 * do, which is also how the caller knows a stage is waiting on results.
 */
export function advanceStage(state: TournamentState, stageId: StageId): DomainEvent[] {
  const config = stageConfigOf(state, stageId);
  const runtime = state.stages.find((s) => s.id === stageId);
  if (!config || !runtime) return [];

  if (config.kind === "swiss") {
    if (outstandingMatches(state, stageId).length > 0) return [];
    const target = swissRoundTarget(config, runtime.entrantIds.length);
    if (runtime.roundsGenerated >= target) return [];
    return swissRoundEvents(state, config, runtime.entrantIds, runtime.groups, runtime.roundsGenerated);
  }

  if (config.kind === "double_elimination" && config.grandFinalReset && config.playGrandFinal) {
    return grandFinalResetEvents(state, stageId);
  }

  return [];
}

/**
 * The lower-bracket entrant has beaten the unbeaten one. Both now have a single
 * defeat, so the bracket owes them a decider.
 */
function grandFinalResetEvents(state: TournamentState, stageId: StageId): DomainEvent[] {
  const matches = matchesOfStage(state, stageId);
  const grandFinal = matches.find((m) => m.bracket === "grand_final" && m.roundIndex >= 0 && m.order === 0);
  if (!grandFinal || grandFinal.status !== "complete") return [];
  if (matches.some((m) => m.id.endsWith("grand_final.r1.m0"))) return [];

  const outcome = outcomeOfMatch(grandFinal, state.config.score);
  // Side 1 is the entrant who came up through the lower bracket, by construction.
  if (!outcome || outcome.winner !== 1) return [];

  const reset = grandFinalResetMatch(stageId, grandFinal);
  return [
    { type: "round_generated", stageId, roundIndex: reset.roundIndex, matches: [reset] },
  ];
}

/** True when every fixture a stage will ever have has been played. */
export function isStageComplete(state: TournamentState, stageId: StageId): boolean {
  const config = stageConfigOf(state, stageId);
  const runtime = state.stages.find((s) => s.id === stageId);
  if (!config || !runtime?.started) return false;

  if (outstandingMatches(state, stageId).length > 0) return false;

  if (config.kind === "swiss") {
    if (runtime.roundsGenerated >= swissRoundTarget(config, runtime.entrantIds.length)) return true;
    // Everybody left: no other round can be drawn.
    return !activeEntrants(state).some((e) => runtime.entrantIds.includes(e.id));
  }
  if (config.kind === "ladder") return false; // A ladder has no end.
  if (config.kind === "double_elimination" && config.grandFinalReset && config.playGrandFinal) {
    return grandFinalResetEvents(state, stageId).length === 0;
  }

  return matchesOfStage(state, stageId).length > 0;
}

/** The next stage waiting to be opened, if the one before it has finished. */
export function nextStageToStart(state: TournamentState): StageId | null {
  for (const stage of state.config.stages) {
    const runtime = state.stages.find((s) => s.id === stage.id);
    if (!runtime?.started) {
      const index = state.config.stages.findIndex((s) => s.id === stage.id);
      if (index === 0) return stage.id;
      const previous = state.config.stages[index - 1];
      return previous && isStageComplete(state, previous.id) ? stage.id : null;
    }
  }
  return null;
}
