/**
 * Entering a result.
 *
 * This is the thing the app exists to do, and it is done standing up, one-handed,
 * often in the sun. So the score fields *are* the interface: no dialog to open,
 * no button to hunt for. Type two numbers, press enter, the round moves on.
 *
 * The shape of the form follows the configured score kind, which is why one
 * component serves a counted score, a set of sets, a race and a bare verdict
 * without knowing what any of them are.
 */

import {
  normalizeResult,
  teamsOf,
  type Match,
  type MatchResult,
  type ScoreConfig,
  type TournamentState,
} from "@bracketeer/engine";
import { useEffect, useRef, useState } from "react";
import { sideName, sideScore, toNumber } from "../lib/format.js";
import { Button, inputClass, Label } from "./Sheet.js";

interface Props {
  state: TournamentState;
  /** As it was when the form was opened: what is typed is about these players. */
  match: Match;
  onSubmit: (result: MatchResult) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}

export function ScoreEntry(props: Props) {
  const { state, match } = props;
  // Said before the correction, because it can take scores away further on.
  const playedSince =
    match.result !== null &&
    state.matches.some(
      (m) =>
        m.result !== null &&
        m.sides.some((s) => s.source !== null && s.source.from !== "qualifier" && s.source.matchId === match.id),
    );

  // Another device, or another tab, may see to the same fixture while this is filled in,
  // or to an earlier one, which sends other players to it.
  const now = state.matches.find((m) => m.id === match.id);
  const [opened] = useState(state);
  const resultOf = (s: TournamentState) => JSON.stringify(s.matches.find((m) => m.id === match.id)?.result);
  const teams = (s: TournamentState, m: Match) => JSON.stringify(teamsOf(s, m));
  const blocked = !now
    ? "This fixture was taken back on another device, so this score cannot be recorded."
    : state.config.score.kind !== opened.config.score.kind
      ? "Results are recorded another way since, by a change made on another device, so this score cannot be recorded."
      : teams(state, now) !== teams(opened, match) || now.status === "void"
        ? `This fixture changed on another device, so this score cannot be recorded. It is now ${now.sides.map((_, i) => sideName(state, now, i)).join(" v ")}.`
        : null;
  const elsewhere =
    now?.result && resultOf(state) !== resultOf(opened)
      ? `Another device recorded ${now.sides.map((_, i) => `${sideName(state, now, i)} ${sideScore(now.result, i)}`).join(", ")}. Recording yours replaces it.`
      : null;
  const said = blocked ?? elsewhere;

  return (
    <div className="space-y-3">
      {said ? (
        <p role="status" className="text-signal-ink text-sm">
          {said}
        </p>
      ) : null}
      {playedSince ? (
        <p className="text-ink-2 text-sm">
          Later fixtures have been played since. If this sends somebody else through, their scores
          are cleared. Undo brings them back.
        </p>
      ) : null}
      {/* Disabled rather than gone: what was typed can still be read, and is back with the players. */}
      <fieldset disabled={blocked !== null} className="min-w-0">
        <EntryForm {...props} state={blocked === null ? state : opened} onCancel={blocked === null ? props.onCancel : undefined} />
      </fieldset>
      {blocked && props.onCancel ? (
        <Button variant="quiet" onClick={props.onCancel}>
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

function EntryForm({ state, match, onSubmit, onCancel, autoFocus = true }: Props) {
  const score = state.config.score;
  const sides = match.sides.map((_, i) => sideName(state, match, i));

  /** Correcting a result starts from what was recorded, not from blank fields. */
  const recorded = match.result;

  /**
   * Another fixture waits for the winner of this one. A draw sends nobody on,
   * which the bracket reads as an empty seat: the next opponent goes through
   * without playing.
   */
  const feedsAnother = state.matches.some((m) =>
    m.sides.some((s) => s.source !== null && s.source.from !== "qualifier" && s.source.matchId === match.id),
  );
  const refuse = (result: MatchResult): string | null =>
    feedsAnother && normalizeResult(result, score, sides.length).isDraw
      ? "Somebody has to go through. Give the deciding point to the side that did."
      : null;

  switch (score.kind) {
    case "points":
      return (
        <PointsEntry
          sides={sides}
          score={score}
          initial={recorded?.kind === "points" ? recorded.scores : []}
          refuse={refuse}
          onSubmit={onSubmit}
          onCancel={onCancel}
          autoFocus={autoFocus}
        />
      );
    case "sets":
      return (
        <SetsEntry
          sides={sides}
          score={score}
          initial={recorded?.kind === "sets" ? recorded.sets : []}
          refuse={refuse}
          onSubmit={onSubmit}
          onCancel={onCancel}
          autoFocus={autoFocus}
        />
      );
    case "outcome":
      return <OutcomeEntry sides={sides} score={score} refuse={refuse} onSubmit={onSubmit} onCancel={onCancel} />;
    case "placement":
      return <PlacementEntry sides={sides} onSubmit={onSubmit} onCancel={onCancel} />;
    case "time":
      return (
        <TimeEntry
          sides={sides}
          initial={recorded?.kind === "time" ? recorded.times : []}
          refuse={refuse}
          onSubmit={onSubmit}
          onCancel={onCancel}
          autoFocus={autoFocus}
        />
      );
  }
}

const typed = (value: number | null | undefined): string => (value === null || value === undefined ? "" : String(value));

/** The next key replaces what is there, which is what correcting a figure is. */
const selectAll = (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select();

function Actions({ onCancel, submitLabel = "Record" }: { onCancel?: () => void; submitLabel?: string }) {
  return (
    <div className="flex items-center gap-2">
      <Button type="submit" variant="primary">
        {submitLabel}
      </Button>
      {onCancel ? (
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

function PointsEntry({
  sides,
  score,
  initial,
  refuse,
  onSubmit,
  onCancel,
  autoFocus,
}: {
  sides: string[];
  score: Extract<ScoreConfig, { kind: "points" }>;
  initial: readonly number[];
  refuse: (r: MatchResult) => string | null;
  onSubmit: (r: MatchResult) => void;
  onCancel?: () => void;
  autoFocus: boolean;
}) {
  const [values, setValues] = useState<string[]>(() => sides.map((_, i) => typed(initial[i])));
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) first.current?.focus();
  }, [autoFocus]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const scores = values.map(toNumber);

    if (values.some((v) => v.trim() === "") || scores.some((n) => !Number.isFinite(n))) {
      setError("Enter a score for each side.");
      return;
    }
    if (scores.some((n) => n < 0)) {
      setError("Scores cannot be negative.");
      return;
    }
    if (score.integerOnly && scores.some((n) => !Number.isInteger(n))) {
      setError("Scores must be whole numbers.");
      return;
    }
    const ceiling = score.cap ?? score.target;
    if (ceiling !== null && scores.some((n) => n > ceiling)) {
      setError(`This tournament plays to ${ceiling}.`);
      return;
    }
    if (!score.allowDraw && new Set(scores).size === 1) {
      setError("This tournament does not allow draws.");
      return;
    }

    const result: MatchResult = { kind: "points", scores };
    const problem = refuse(result);
    if (problem) setError(problem);
    else onSubmit(result);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="space-y-2">
        {sides.map((name, i) => (
          <div key={i} className="flex items-center gap-3">
            <span className="text-ink min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
            <input
              ref={i === 0 ? first : undefined}
              value={values[i] ?? ""}
              onChange={(e) => {
                setError(null);
                setValues((v) => v.map((old, j) => (i === j ? e.target.value : old)));
              }}
              onFocus={selectAll}
              // A dedicated numeric keypad matters more than the field looking tidy.
              // The point is on it only where the rules take half points.
              inputMode={score.integerOnly ? "numeric" : "decimal"}
              aria-label={`Score for ${name}`}
              className={`${inputClass} tnum w-20 shrink-0 text-center font-mono text-lg`}
              placeholder={score.target ? String(score.target) : "0"}
            />
          </div>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-signal-ink text-sm">
          {error}
        </p>
      ) : null}
      <Actions onCancel={onCancel} />
    </form>
  );
}

function SetsEntry({
  sides,
  score,
  initial,
  refuse,
  onSubmit,
  onCancel,
  autoFocus,
}: {
  sides: string[];
  score: Extract<ScoreConfig, { kind: "sets" }>;
  initial: readonly (readonly number[])[];
  refuse: (r: MatchResult) => string | null;
  onSubmit: (r: MatchResult) => void;
  onCancel?: () => void;
  autoFocus: boolean;
}) {
  const maxSets = score.bestOf;
  const [sets, setSets] = useState<string[][]>(() =>
    Array.from({ length: Math.max(maxSets, initial.length) }, (_, s) => sides.map((_, i) => typed(initial[s]?.[i]))),
  );
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) first.current?.focus();
  }, [autoFocus]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    // A best-of-five that ends in three is normal; drop the sets nobody played.
    const played = sets.filter((set) => set.some((v) => v.trim() !== ""));
    if (played.length === 0) {
      setError("Enter at least one set.");
      return;
    }
    if (played.some((set) => set.some((v) => v.trim() === "" || !Number.isFinite(toNumber(v))))) {
      setError("Fill in both scores for every set you played.");
      return;
    }
    if (played.some((set) => set.some((v) => toNumber(v) < 0))) {
      setError("Scores cannot be negative.");
      return;
    }
    const result: MatchResult = { kind: "sets", sets: played.map((set) => set.map(toNumber)) };
    const problem = refuse(result);
    if (problem) setError(problem);
    else onSubmit(result);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex gap-2 overflow-x-auto pb-1">
        <div className="min-w-28 shrink-0 space-y-2 pt-6">
          {sides.map((name, i) => (
            <div key={i} className="flex h-10 items-center text-sm font-medium">
              <span className="truncate">{name}</span>
            </div>
          ))}
        </div>
        {sets.map((set, s) => (
          <div key={s} className="shrink-0 space-y-2">
            <Label className="block text-center">{s + 1}</Label>
            {set.map((value, i) => (
              <input
                key={i}
                ref={s === 0 && i === 0 ? first : undefined}
                value={value}
                onChange={(e) => {
                  setError(null);
                  setSets((current) =>
                    current.map((row, rs) =>
                      rs === s ? row.map((old, ri) => (ri === i ? e.target.value : old)) : row,
                    ),
                  );
                }}
                onFocus={selectAll}
                inputMode="numeric"
                aria-label={`Set ${s + 1}, ${sides[i]}`}
                className={`${inputClass} tnum w-14 text-center font-mono`}
              />
            ))}
          </div>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-signal-ink text-sm">
          {error}
        </p>
      ) : null}
      <Actions onCancel={onCancel} />
    </form>
  );
}

function OutcomeEntry({
  sides,
  score,
  refuse,
  onSubmit,
  onCancel,
}: {
  sides: string[];
  score: Extract<ScoreConfig, { kind: "outcome" }>;
  refuse: (r: MatchResult) => string | null;
  onSubmit: (r: MatchResult) => void;
  onCancel?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const draw = () => {
    const result: MatchResult = { kind: "outcome", winner: null };
    const problem = refuse(result);
    if (problem) setError("Somebody has to go through, so this fixture cannot end in a draw.");
    else onSubmit(result);
  };

  return (
    <div className="space-y-2">
      {sides.map((name, i) => (
        <Button key={i} className="w-full justify-start" onClick={() => onSubmit({ kind: "outcome", winner: i })}>
          {name} wins
        </Button>
      ))}
      {score.allowDraw ? (
        <Button className="w-full justify-start" onClick={draw}>
          Draw
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-signal-ink text-sm">
          {error}
        </p>
      ) : null}
      {onCancel ? (
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A finishing order. Tapping the names in the order they finished is faster and
 * less error-prone than typing positions, especially one-handed.
 */
function PlacementEntry({
  sides,
  onSubmit,
  onCancel,
}: {
  sides: string[];
  onSubmit: (r: MatchResult) => void;
  onCancel?: () => void;
}) {
  const [order, setOrder] = useState<number[]>([]);
  const remaining = sides.map((_, i) => i).filter((i) => !order.includes(i));

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        {order.map((sideIndex, position) => (
          <div key={sideIndex} className="border-rule flex items-center gap-3 border-b pb-1.5">
            <span className="tnum text-signal w-6 font-mono text-lg font-semibold">{position + 1}</span>
            <span className="flex-1 truncate text-sm font-medium">{sides[sideIndex]}</span>
            <Button variant="quiet" onClick={() => setOrder((o) => o.filter((i) => i !== sideIndex))}>
              Undo
            </Button>
          </div>
        ))}
      </div>

      {remaining.length > 0 ? (
        <div className="space-y-1.5">
          <Label>Tap in finishing order</Label>
          {remaining.map((sideIndex) => (
            <Button
              key={sideIndex}
              className="w-full justify-start"
              onClick={() => setOrder((o) => [...o, sideIndex])}
            >
              {sides[sideIndex]}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          disabled={remaining.length > 0}
          onClick={() => onSubmit({ kind: "placement", places: order.map((i) => [i]) })}
        >
          Record
        </Button>
        {onCancel ? (
          <Button variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function TimeEntry({
  sides,
  initial,
  refuse,
  onSubmit,
  onCancel,
  autoFocus,
}: {
  sides: string[];
  initial: readonly (number | null)[];
  refuse: (r: MatchResult) => string | null;
  onSubmit: (r: MatchResult) => void;
  onCancel?: () => void;
  autoFocus: boolean;
}) {
  const [values, setValues] = useState<string[]>(() => sides.map((_, i) => typed(initial[i])));
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus) first.current?.focus();
  }, [autoFocus]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    // A blank is meaningful here: it records somebody who did not finish.
    const times = values.map((v) => (v.trim() === "" ? null : toNumber(v)));
    if (times.every((t) => t === null)) {
      setError("Enter a time for at least one competitor.");
      return;
    }
    if (times.some((t) => t !== null && (!Number.isFinite(t) || t < 0))) {
      setError("Times must be positive numbers, in one unit: 83.2 rather than 1:23.2.");
      return;
    }
    const result: MatchResult = { kind: "time", times };
    const problem = refuse(result);
    if (problem) setError(problem);
    else onSubmit(result);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="space-y-2">
        {sides.map((name, i) => (
          <div key={i} className="flex items-center gap-3">
            <span className="text-ink min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
            <input
              ref={i === 0 ? first : undefined}
              value={values[i] ?? ""}
              onChange={(e) => {
                setError(null);
                setValues((v) => v.map((old, j) => (i === j ? e.target.value : old)));
              }}
              onFocus={selectAll}
              inputMode="decimal"
              aria-label={`Time for ${name}`}
              placeholder="DNF"
              className={`${inputClass} tnum w-24 shrink-0 text-center font-mono`}
            />
          </div>
        ))}
      </div>
      <p className="text-ink-3 text-xs">Leave a time blank to record a competitor who did not finish.</p>
      {error ? (
        <p role="alert" className="text-signal-ink text-sm">
          {error}
        </p>
      ) : null}
      <Actions onCancel={onCancel} />
    </form>
  );
}
