/**
 * Turning engine values into the words and figures the sheet prints.
 */

import type { Match, MatchResult, ScoreConfig, TournamentState } from "@bracketeer/engine";
import { outcomeOfMatch, teamsOf } from "@bracketeer/engine";

const nameIndex = new WeakMap<TournamentState["entrants"], Map<string, string>>();

export function entrantName(state: TournamentState, id: string | null): string {
  if (!id) return "—";
  let names = nameIndex.get(state.entrants);
  if (!names) {
    names = new Map(state.entrants.map((e) => [e.id, e.name]));
    nameIndex.set(state.entrants, names);
  }
  return names.get(id) ?? "—";
}

/** Who is on one side of a fixture: a name, or the partners who share it. */
export function sideName(state: TournamentState, match: Match, side: number): string {
  return (teamsOf(state, match)[side] ?? [null]).map((id) => entrantName(state, id)).join(" & ");
}

/** What a results sheet writes against one side: its score, its sets, its place or its time. */
export function sideScore(result: MatchResult | null, side: number): string {
  if (!result) return "";

  switch (result.kind) {
    case "points":
      return String(result.scores[side] ?? "");
    case "sets":
      return result.sets.map((set) => set[side] ?? "").join("  ");
    case "outcome":
      return result.winner === null ? "draw" : "";
    case "placement": {
      const tier = result.places.findIndex((places) => places.includes(side));
      // Two tied for second share the place, and the next one is fourth.
      return tier < 0 ? "" : String(result.places.slice(0, tier).flat().length + 1);
    }
    case "time": {
      const time = result.times[side];
      return time === null || time === undefined ? "DNF" : String(time);
    }
  }
}

/** A typed number, written with a decimal point or a decimal comma. NaN when it is not one. */
export function toNumber(text: string): number {
  const clean = text.trim().replace(",", ".");
  return clean === "" ? Number.NaN : Number(clean);
}

/** Which side won, for emphasising the winner's name. */
export function winningSideIndex(match: Match, score: ScoreConfig): number | null {
  return outcomeOfMatch(match, score)?.winner ?? null;
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dateTime.format(date);
}

export function formatTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : timeOnly.format(date);
}

/** The day a fixture falls on where the reader is, as a sortable key. */
export function localDay(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(date);
}

/** A signed figure, so a point difference reads as a gain or a loss at a glance. */
export function signed(value: number, digits = 0): string {
  const rounded = Number(value.toFixed(digits));
  if (rounded > 0) return `+${rounded}`;
  return String(rounded);
}

export function round(value: number, digits = 0): string {
  return String(Number(value.toFixed(digits)));
}

export const TIEBREAKER_LABELS: Record<string, string> = {
  points: "PTS",
  wins: "W",
  head_to_head: "H2H",
  buchholz: "BUCH",
  median_buchholz: "MBUC",
  sonneborn_berger: "SB",
  point_diff: "±",
  points_for: "PF",
  points_against: "PA",
  opponent_avg_rating: "OPP",
  rating: "RTG",
  matches_played: "PL",
  drawn_lot: "LOT",
};

export const TIEBREAKER_TITLES: Record<string, string> = {
  points: "Competition points",
  wins: "Wins",
  head_to_head: "Results between the tied entrants",
  buchholz: "Buchholz — the strength of the opponents you faced",
  median_buchholz: "Median Buchholz — Buchholz with the best and worst opponent dropped",
  sonneborn_berger: "Sonneborn-Berger — the strength of the opponents you beat",
  point_diff: "Point difference",
  points_for: "Points scored",
  points_against: "Points conceded",
  opponent_avg_rating: "Average opponent rating",
  rating: "Rating",
  matches_played: "Matches played",
  drawn_lot: "Drawn lot",
};

export const STAGE_LABELS: Record<string, string> = {
  single_elimination: "Single elimination",
  double_elimination: "Double elimination",
  round_robin: "Round robin",
  swiss: "Swiss",
  groups: "Groups",
  ladder: "Ladder",
  stepladder: "Stepladder",
  page_playoff: "Page playoff",
};

export const BRACKET_LABELS: Record<string, string> = {
  main: "Main draw",
  lower: "Lower bracket",
  consolation: "Consolation",
  grand_final: "Grand final",
  third_place: "Third place",
};
