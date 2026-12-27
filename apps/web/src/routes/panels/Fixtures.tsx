/**
 * The fixtures.
 *
 * The first thing on the page is what needs a score, at the largest type in the
 * interface, with the entry fields opening in place. Everything already played
 * sits below in a quieter register — present for checking, not competing for
 * attention with the fixture somebody is standing next to.
 */

import { fixturesOf, recordResult, type Match } from "@bracketeer/engine";
import { useState } from "react";
import { ScoreEntry } from "../../components/ScoreEntry.js";
import { Button, Empty, Figure, Label, Marker, Section } from "../../components/Sheet.js";
import { formatTime, sideName, sideScore, winningSideIndex } from "../../lib/format.js";
import type { Store } from "../Tournament.js";
import { Challenges } from "./Challenges.js";

export function FixturesPanel({ store }: { store: Store }) {
  const { state, dispatch } = store;
  /** The fixture being scored, as it was when it was opened, and whether it already had a result. */
  const [form, setForm] = useState<{ match: Match; correcting: boolean; undos: number } | null>(null);
  // Undone here, and not on another device: the form is then for the fixture as it is now.
  if (form && form.undos !== store.undos) {
    const match = state.matches.find((m) => m.id === form.match.id);
    setForm(match ? { match, correcting: match.result !== null, undos: store.undos } : null);
  }
  const editing = form?.match.id ?? null;
  const [justRecorded, setJustRecorded] = useState<string | null>(null);

  const drawn = fixturesOf(state);
  // Taken back on another device: what is typed for it stays on screen.
  const fixtures = form && !drawn.some((m) => m.id === editing) ? [...drawn, form.match] : drawn;
  // A result that arrives from another device moves its fixture down the page. The
  // one being scored stays where it is, or what is typed in it would be lost.
  const ready = fixtures.filter((m) => (m.id === editing ? !form?.correcting : m.status === "ready"));
  const played = fixtures
    .filter((m) => (m.id === editing ? form?.correcting : m.status === "complete" || m.status === "bye"))
    .slice()
    .reverse();
  const waiting = fixtures.filter((m) => m.id !== editing && m.status === "pending");

  const challenges = <Challenges store={store} />;

  if (state.matches.length === 0 && !form) {
    return (
      <div className="space-y-12">
        {challenges}
        <Empty title="No fixtures yet">
          {state.stages.length > 0
            ? "Fixtures appear here as they are made."
            : state.entrants.some((e) => e.status === "active")
              ? "Start the tournament to draw the first round."
              : "Add your entrants, then start the tournament to draw the first round."}
        </Empty>
      </div>
    );
  }

  const names = (match: Match) => (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {match.sides.map((_, i) => (
        <span key={i} className="text-ink min-w-0 text-xl leading-tight font-medium wrap-anywhere sm:text-2xl">
          {sideName(state, match, i)}
          {i < match.sides.length - 1 ? <span className="text-ink-3 px-2 font-normal">v</span> : null}
        </span>
      ))}
    </div>
  );

  const record = (match: Match) => (
    <ScoreEntry
      key={form && JSON.stringify([form.match.result, form.match.sides])}
      state={state}
      match={form?.match ?? match}
      onSubmit={(result) => {
        dispatch(recordResult(state, match.id, result));
        setForm(null);
        setJustRecorded(match.id);
      }}
      onCancel={() => setForm(null)}
    />
  );

  return (
    <div className="space-y-12">
      {challenges}
      <Section
        label="To be played"
        meta={ready.length > 0 ? `${ready.length} awaiting a score` : undefined}
      >
        {ready.length === 0 ? (
          <Empty title="Nothing to score right now">
            Either every fixture is done, or the next round is waiting to be drawn.
          </Empty>
        ) : (
          <ul>
            {ready.map((match) => (
              <li key={match.id} className="border-rule border-b py-4">
                <div className="flex items-baseline gap-2">
                  <Marker state="live" />
                  <Label>{match.label ?? "Fixture"}</Label>
                  {match.scheduledAt ? (
                    <Figure className="text-xs">{formatTime(match.scheduledAt)}</Figure>
                  ) : null}
                  {match.venueId ? (
                    <span className="text-ink-3 text-xs">
                      {state.config.schedule.venues.find((v) => v.id === match.venueId)?.name ??
                        match.venueId}
                    </span>
                  ) : null}
                </div>

                {editing === match.id ? (
                  <div className="mt-3 pl-4">{record(match)}</div>
                ) : store.readOnly ? (
                  <div className="mt-1.5 pl-4">{names(match)}</div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setForm({ match, correcting: false, undos: store.undos })}
                    className="mt-1.5 block w-full pl-4 text-left"
                  >
                    {names(match)}
                    <span className="text-signal-ink sheet-label mt-1.5 inline-block">
                      Enter the score
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {played.length > 0 ? (
        <Section label="Results" meta={`${played.length} played`}>
          <ul>
            {played.map((match) => {
              const winner = winningSideIndex(match, state.config.score);

              return (
                <li
                  key={match.id}
                  className={`border-rule border-b ${justRecorded === match.id ? "settle" : ""}`}
                >
                  {editing === match.id ? (
                    <div className="py-4">
                      <Label>Correcting {match.label ?? "fixture"}</Label>
                      <div className="mt-3">{record(match)}</div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3 py-2.5">
                      <Marker state="done" />
                      <div className="min-w-0 flex-1">
                        {match.sides.map((side, i) => (
                          <div key={i} className="flex items-baseline gap-3">
                            <span
                              className={`min-w-0 flex-1 truncate text-sm ${
                                winner === i ? "text-ink font-semibold" : "text-ink-2"
                              }`}
                            >
                              {sideName(state, match, i)}
                            </span>
                            <Figure emphasis={winner === i}>
                              {match.status === "bye" ? (side.entrantId ? "bye" : "") : sideScore(match.result, i)}
                            </Figure>
                          </div>
                        ))}
                      </div>
                      {match.status !== "bye" && !store.readOnly ? (
                        <Button
                          variant="quiet"
                          className="no-print"
                          onClick={() => setForm({ match, correcting: true, undos: store.undos })}
                          title="Correct this result"
                        >
                          Edit
                        </Button>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}

      {waiting.length > 0 ? (
        <Section label="Still to come" meta={`${waiting.length} waiting on earlier fixtures`}>
          <ul>
            {waiting.slice(0, 12).map((match) => (
              <li key={match.id} className="border-rule flex items-center gap-3 border-b py-2">
                <Marker state="waiting" />
                <span className="text-ink-3 min-w-0 flex-1 truncate text-sm">
                  {match.sides.map((_, i) => sideName(state, match, i)).join("  v  ")}
                </span>
                <Label>{match.label ?? ""}</Label>
              </li>
            ))}
          </ul>
          {waiting.length > 12 ? (
            <p className="text-ink-3 py-2 text-xs">
              and {waiting.length - 12} more — the full draw is on the Draw tab.
            </p>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
}
