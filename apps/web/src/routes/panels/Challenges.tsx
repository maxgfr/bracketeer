/**
 * Challenges, for a ladder.
 *
 * A ladder has no draw: somebody challenges a player a few rungs above, and that
 * is the fixture. Every other shape makes its own, so this shows nothing for them.
 */

import { buildChallenge, ladderOrder, legalChallenges, type StageConfig, type StageRuntime, type TournamentState } from "@bracketeer/engine";
import { useState } from "react";
import { Button, Field, Section, Select } from "../../components/Sheet.js";
import { entrantName } from "../../lib/format.js";
import type { Store } from "../Tournament.js";

/** The ladder being climbed, with its order as it stands, or null. */
export function ladderOf(state: TournamentState): { runtime: StageRuntime; config: Extract<StageConfig, { kind: "ladder" }>; order: string[] } | null {
  for (const runtime of state.stages) {
    const config = state.config.stages.find((s) => s.id === runtime.id);
    if (config?.kind === "ladder") {
      return { runtime, config, order: ladderOrder(state, runtime.id, runtime.entrantIds, config.takeRungOnWin) };
    }
  }
  return null;
}

export function Challenges({ store }: { store: Store }) {
  const { state, dispatch } = store;
  const [challenger, setChallenger] = useState("");
  const [defender, setDefender] = useState("");

  const ladder = ladderOf(state);
  if (!ladder || store.readOnly) return null;

  const { runtime, config, order } = ladder;
  const active = new Set(state.entrants.filter((e) => e.status === "active").map((e) => e.id));
  const above = (id: string) => legalChallenges(order, id, config.challengeRange).filter((e) => active.has(e));
  // The top rung has nobody to challenge.
  const from = order.filter((id) => active.has(id) && above(id).length > 0);
  const chosen = from.includes(challenger) ? challenger : (from[from.length - 1] ?? "");
  const targets = above(chosen);
  const target = targets.includes(defender) ? defender : (targets[targets.length - 1] ?? "");
  if (from.length === 0) return null;

  const rung = (id: string) => `${order.indexOf(id) + 1}. ${entrantName(state, id)}`;

  return (
    <Section label="A challenge" meta={`Up to ${config.challengeRange} rungs above`}>
      <div className="grid items-end gap-5 py-5 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Challenger">
          <Select value={chosen} onChange={(e) => setChallenger(e.target.value)}>
            {from.map((id) => (
              <option key={id} value={id}>
                {rung(id)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Challenged">
          <Select value={target} onChange={(e) => setDefender(e.target.value)}>
            {targets.map((id) => (
              <option key={id} value={id}>
                {rung(id)}
              </option>
            ))}
          </Select>
        </Field>
        <Button
          variant="primary"
          className="min-h-10"
          onClick={() =>
            dispatch({
              type: "round_generated",
              stageId: runtime.id,
              roundIndex: runtime.roundsGenerated,
              matches: [buildChallenge(runtime.id, chosen, target, runtime.roundsGenerated)],
            })
          }
        >
          Add the challenge
        </Button>
      </div>
    </Section>
  );
}
