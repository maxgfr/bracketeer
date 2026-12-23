/**
 * Swiss and other pairing-driven formats.
 *
 * Unlike a bracket or a Berger table, a Swiss round cannot be planned ahead:
 * who you play next depends on how everyone has done so far. Rounds are
 * therefore produced one at a time, and each is committed to the log as a
 * decision rather than as an instruction to re-derive later.
 *
 * This is also where a competitor who loses early keeps playing. There is no
 * elimination — a bad start costs you the leaders, not the tournament.
 */

import type { PairingConfig } from "../domain/config.js";
import type { EntrantId, Match, StageId } from "../domain/entities.js";
import {
  chunkIntoGroups,
  pairRound,
  pairTeams,
  type PairingHistory,
  type PairingRequest,
} from "../pairing/index.js";
import { shuffle, type Rng } from "../util/rng.js";
import { draft, matchId, slot } from "./builders.js";

export interface SwissRoundOptions {
  stageId: StageId;
  roundIndex: number;
  entrantIds: readonly EntrantId[];
  sidesPerMatch: number;
  pairing: PairingConfig;
  history: PairingHistory;
  /** Competition points so far, which is what score groups are built from. */
  points: Map<EntrantId, number>;
  ratings: Map<EntrantId, number>;
  meta: Map<EntrantId, Record<string, string>>;
  rng: Rng;
  hasHomeSide?: boolean;
  groupId?: string | null;
  /** People who enter alone and play in teams made up for the event. */
  teams?: {
    size: number;
    /** Everybody who started, whoever has left since: the partners who are kept are drawn among them. */
    drawnAmong: readonly EntrantId[];
    /** Drawn once and kept, from this stream: the same every round. Null to draw again. */
    kept: Rng | null;
  };
}

export interface SwissRound {
  matches: Match[];
}

export function buildSwissRound(options: SwissRoundOptions): SwissRound {
  const { stageId, roundIndex, groupId, hasHomeSide = false } = options;

  const request: PairingRequest = {
    entrantIds: options.entrantIds,
    sidesPerMatch: options.sidesPerMatch,
    config: options.pairing,
    history: options.history,
    points: options.points,
    ratings: options.ratings,
    meta: options.meta,
    rng: options.rng,
  };

  const fixture = (order: number, sides: Match["sides"], partner = 0): Match => {
    const id = matchId(stageId, "main", roundIndex, order, groupId);
    return draft({
      id: partner > 0 ? `${id}.p${partner}` : id,
      stageId,
      groupId,
      bracket: "main",
      roundIndex,
      order,
      sides,
      label: `Round ${roundIndex + 1}`,
    });
  };
  const byeFor = (entrantId: EntrantId, order: number) =>
    fixture(order, [slot(entrantId, hasHomeSide), slot(null)]);

  const { teams } = options;
  // Too few people for two teams still get to play, one against one.
  if (teams && options.sidesPerMatch === 2 && options.entrantIds.length >= 2 * teams.size) {
    // Without one of them, a team that was kept sits out.
    const kept =
      teams.kept &&
      chunkIntoGroups(shuffle(teams.drawnAmong, teams.kept), teams.size).filter((team) =>
        team.every((id) => options.entrantIds.includes(id)),
      );
    const { fixtures, byes } = pairTeams(request, teams.size, kept);
    return {
      matches: [
        ...fixtures.flatMap(([home, away], order) =>
          home.map((id, partner) =>
            fixture(order, [slot(id, hasHomeSide), slot(away[partner] ?? null)], partner),
          ),
        ),
        ...byes.map((id, i) => byeFor(id, fixtures.length + i)),
      ],
    };
  }

  const outcome = pairRound(request);
  return {
    matches: [
      ...outcome.groups.map((group, order) =>
        fixture(order, group.map((id, i) => slot(id, hasHomeSide && i === 0))),
      ),
      ...outcome.byes.map((id, i) => byeFor(id, outcome.groups.length + i)),
    ],
  };
}

/**
 * How many rounds a Swiss event needs when the organiser has not said.
 *
 * ceil(log2(n)) is the point at which one entrant can be undefeated and the
 * field is separated enough to rank — the same reasoning behind a knockout's
 * round count, without knocking anybody out.
 */
export function defaultSwissRounds(entrantCount: number): number {
  if (entrantCount < 2) return 0;
  return Math.max(1, Math.ceil(Math.log2(entrantCount)));
}
