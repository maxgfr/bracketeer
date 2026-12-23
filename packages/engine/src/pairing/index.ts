/**
 * Pairing: deciding who plays whom.
 *
 * The strategy chooses what a good round looks like; the constraint layer says
 * what to avoid; the solver reconciles the two. Strategies that decide
 * structurally (`seeded`, `berger`) bypass the solver, because their answer is
 * determined by the format rather than by preference.
 */

import type { PairingConfig, PairingStrategy } from "../domain/config.js";
import type { EntrantId } from "../domain/entities.js";
import { shuffle, type Rng } from "../util/rng.js";
import { buildScoreGroups, pairCost, separationCost, type CostContext, type SeparationContext } from "./cost.js";
import { byesReceived, timesPartnered, type PairingHistory } from "./history.js";
import { chunkIntoGroups, solvePairing } from "./solver.js";

export * from "./berger.js";
export * from "./cost.js";
export * from "./history.js";
export * from "./seeding.js";
export * from "./solver.js";

export interface PairingRequest {
  /** Entrants available this round, in a deterministic order. */
  entrantIds: readonly EntrantId[];
  sidesPerMatch: number;
  config: PairingConfig;
  history: PairingHistory;
  /** Competition points so far, for `closest_record`. */
  points: Map<EntrantId, number>;
  ratings: Map<EntrantId, number>;
  meta: Map<EntrantId, Record<string, string>>;
  rng: Rng;
}

export interface PairingOutcome {
  /** One entry per fixture; each holds that fixture's sides in order. */
  groups: EntrantId[][];
  /** Entrants with no fixture this round. */
  byes: EntrantId[];
  /** Constraints the solver had to break, with how many times. */
  brokenConstraints: Record<string, number>;
  /** False when the search hit its budget and returned its best effort. */
  optimal: boolean;
}

/** Sort entrants along the axis the strategy cares about, best first. */
function orderForStrategy(request: PairingRequest, strategy: PairingStrategy): EntrantId[] {
  const ids = request.entrantIds.slice();

  switch (strategy) {
    case "random":
      return shuffle(ids, request.rng);
    case "closest_rating":
    case "rating_spread":
      return ids.sort((a, b) => (request.ratings.get(b) ?? 0) - (request.ratings.get(a) ?? 0));
    case "closest_record":
      return ids.sort((a, b) => {
        const diff = (request.points.get(b) ?? 0) - (request.points.get(a) ?? 0);
        // Inside a score group, order by rating so pairings stay stable and the
        // strongest of the group meets the strongest available opponent.
        return diff !== 0 ? diff : (request.ratings.get(b) ?? 0) - (request.ratings.get(a) ?? 0);
      });
    case "seeded":
    case "berger":
      return ids;
  }
}

/**
 * Choose who sits out, when the field does not divide evenly.
 *
 * `balanceByes` makes previous byes dominate the choice, so the same person is
 * not stood down twice while somebody else has played every round.
 */
function assignByes(
  ordered: readonly EntrantId[],
  count: number,
  config: PairingConfig,
  history: PairingHistory,
  rng: Rng,
): { byes: EntrantId[]; playing: EntrantId[] } {
  if (count <= 0) return { byes: [], playing: ordered.slice() };

  // Start from the order the policy prefers: whoever it would stand down first.
  // `ordered` is strongest first, so "lowest ranked" reads it backwards.
  const preferred =
    config.byePolicy === "random"
      ? shuffle(ordered, rng)
      : config.byePolicy === "highest_ranked"
        ? ordered.slice()
        : ordered.slice().reverse();

  // Then let bye balance override it. Sorting is stable, so entrants who have
  // sat out equally often keep the policy's order — but nobody sits out twice
  // while somebody else has played every round.
  const pool = config.constraints.balanceByes.enabled
    ? preferred
        .slice()
        .sort((a, b) => byesReceived(history, a) - byesReceived(history, b))
    : preferred;

  const byes = pool.slice(0, count);
  const byeSet = new Set(byes);
  return { byes, playing: ordered.filter((id) => !byeSet.has(id)) };
}

/**
 * Pair one round.
 *
 * Deterministic: the same request produces the same round on every device,
 * which is what lets peers replay a shared log without diverging.
 */
export function pairRound(request: PairingRequest): PairingOutcome {
  const strategy = request.config.strategy;
  const ordered = orderForStrategy(request, strategy);
  const sides = Math.max(2, request.sidesPerMatch);

  const leftOver = ordered.length % sides;
  const { byes, playing } = assignByes(
    ordered,
    leftOver,
    request.config,
    request.history,
    request.rng,
  );

  const brokenConstraints: Record<string, number> = {};

  if (playing.length === 0) {
    return { groups: [], byes, brokenConstraints, optimal: true };
  }

  // Free-for-all fixtures are a partition, not a matching: the list is already
  // sorted along the strategy's axis, so chunking it is what "group the closest
  // together" means.
  if (sides > 2) {
    return { groups: chunkIntoGroups(playing, sides), byes, brokenConstraints, optimal: true };
  }

  if (strategy === "seeded") {
    // Strongest meets weakest, second meets second-weakest, and so on.
    const groups: EntrantId[][] = [];
    for (let i = 0; i < playing.length / 2; i += 1) {
      groups.push([playing[i] as EntrantId, playing[playing.length - 1 - i] as EntrantId]);
    }
    return { groups, byes, brokenConstraints, optimal: true };
  }

  const separation: SeparationContext = {
    scoreGroup: buildScoreGroups(playing, request.points),
    ratings: request.ratings,
    ratingRange: ratingRange(playing, request.ratings),
  };

  const context: CostContext = {
    config: request.config,
    history: request.history,
    separation,
    meta: request.meta,
  };

  const solution = solvePairing(
    playing,
    (a, b) => pairCost(a, b, strategy, context).cost,
    request.config.constraints.searchBudget,
  );

  for (const [a, b] of solution.pairs) {
    for (const name of pairCost(a, b, strategy, context).broken) {
      brokenConstraints[name] = (brokenConstraints[name] ?? 0) + 1;
    }
  }

  return {
    groups: solution.pairs.map(([a, b]) => [a, b]),
    byes,
    brokenConstraints,
    optimal: solution.optimal,
  };
}

/** Keeps a partner from coming back ahead of everything else a round would like. */
const SAME_PARTNER = 10_000;

export interface TeamPairingOutcome {
  /** One entry per fixture: its two sides, each with the players on it. */
  fixtures: [EntrantId[], EntrantId[]][];
  byes: EntrantId[];
}

/**
 * Pair one round of teams made up for the occasion.
 *
 * Partners first, then opponents. Partners are drawn again each round, from the
 * people the strategy would have play together and avoiding whoever they already
 * played with — or `kept`, when they were drawn once for the whole event.
 */
export function pairTeams(
  request: PairingRequest,
  teamSize: number,
  kept: readonly EntrantId[][] | null = null,
): TeamPairingOutcome {
  const { config, history, rng } = request;
  const { strategy } = config;
  const settled = strategy === "seeded" || strategy === "berger";
  // Whoever the strategy cannot tell apart is in a drawn order, not the entry list's.
  const entrantIds = settled ? request.entrantIds : shuffle(request.entrantIds, rng);
  const ordered = orderForStrategy({ ...request, entrantIds }, strategy);

  const separation: SeparationContext = {
    scoreGroup: buildScoreGroups(ordered, request.points),
    ratings: request.ratings,
    ratingRange: ratingRange(ordered, request.ratings),
  };
  const context: CostContext = { config, history, separation, meta: request.meta };

  let teams: EntrantId[][];
  let byes: EntrantId[];
  if (kept) {
    const rank = (team: readonly EntrantId[]) => Math.min(...team.map((id) => ordered.indexOf(id)));
    teams = kept.map((team) => team.slice()).sort((a, b) => rank(a) - rank(b));
    if (teams.length % 2 === 1) {
      const captains = teams.map((team) => team[0] as EntrantId);
      const { playing } = assignByes(captains, 1, config, history, rng);
      teams = teams.filter((team) => playing.includes(team[0] as EntrantId));
    }
    const playing = new Set(teams.flat());
    byes = ordered.filter((id) => !playing.has(id));
  } else {
    const chosen = assignByes(ordered, ordered.length % (2 * teamSize), config, history, rng);
    byes = chosen.byes;
    teams = drawPartners(strategy === "seeded" ? strongestWithWeakest(chosen.playing) : chosen.playing, teamSize, {
      cost: (a, b) =>
        timesPartnered(history, a, b) * SAME_PARTNER + separationCost(a, b, strategy, separation),
      budget: config.constraints.searchBudget,
    });
  }

  const { pairs } = solvePairing(
    teams.map((_, i) => String(i)),
    (a, b) => {
      const [one, other] = [teams[Number(a)] ?? [], teams[Number(b)] ?? []];
      let cost = 0;
      for (const x of one) for (const y of other) cost += pairCost(x, y, strategy, context).cost;
      return cost;
    },
    config.constraints.searchBudget,
  );

  return {
    fixtures: pairs.map(([a, b]) => [teams[Number(a)] ?? [], teams[Number(b)] ?? []]),
    byes,
  };
}

/** 1, 8, 2, 7… so that taking them two by two balances the pairs. */
function strongestWithWeakest(ids: readonly EntrantId[]): EntrantId[] {
  return ids.map((_, i) => (i % 2 === 0 ? ids[i / 2] : ids[ids.length - (i + 1) / 2]) as EntrantId);
}

function drawPartners(
  ids: readonly EntrantId[],
  teamSize: number,
  { cost, budget }: { cost: (a: EntrantId, b: EntrantId) => number; budget: number },
): EntrantId[][] {
  if (teamSize === 2) return solvePairing(ids, cost, budget).pairs;

  // Larger teams are not a matching: each is filled with whoever suits it best.
  const left = ids.slice();
  const teams: EntrantId[][] = [];
  while (left.length >= teamSize) {
    const team = left.splice(0, 1);
    while (team.length < teamSize) {
      const costs = left.map((id) => team.reduce((sum, member) => sum + cost(member, id), 0));
      team.push(...left.splice(costs.indexOf(Math.min(...costs)), 1));
    }
    teams.push(team);
  }
  return swapForTheBetter(teams, cost);
}

/** The last teams get whoever is left: two people change places as long as it suits their teams better. */
function swapForTheBetter(teams: EntrantId[][], cost: (a: EntrantId, b: EntrantId) => number): EntrantId[][] {
  /** What `id` costs in a team, in the place of `out`. */
  const fit = (team: readonly EntrantId[], id: EntrantId, out: EntrantId) =>
    team.reduce((sum, member) => (member === out ? sum : sum + cost(member, id)), 0);

  // Each swap lowers the total, so this ends on its own. The limit is for very large fields.
  for (let pass = 0, swapped = true; swapped && pass < 20; pass++) {
    swapped = false;
    for (const [t, one] of teams.entries()) {
      for (const other of teams.slice(t + 1)) {
        for (let i = 0; i < one.length; i++) {
          for (let j = 0; j < other.length; j++) {
            const [a, b] = [one[i] as EntrantId, other[j] as EntrantId];
            const saved = fit(one, a, a) + fit(other, b, b) - fit(one, b, a) - fit(other, a, b);
            if (saved < 1e-9) continue;
            one[i] = b;
            other[j] = a;
            swapped = true;
          }
        }
      }
    }
  }
  return teams;
}

function ratingRange(ids: readonly EntrantId[], ratings: Map<EntrantId, number>): number {
  let min = Infinity;
  let max = -Infinity;
  for (const id of ids) {
    const rating = ratings.get(id);
    if (rating === undefined) continue;
    min = Math.min(min, rating);
    max = Math.max(max, rating);
  }
  return Number.isFinite(min) && Number.isFinite(max) ? max - min : 0;
}
