/**
 * One tournament on two devices, as the storage of the user puts them together.
 */

import {
  addEntrant,
  appendEvent,
  createTournament,
  logFor,
  parseConfig,
  recordResult,
  replay,
  startStage,
  type DomainEvent,
  type EventLog,
} from "@bracketeer/engine";
import { describe, expect, it } from "vitest";
import { isReadable, labelOf, mergeRecord, same, toRecord, type TournamentRecord } from "../src/sync/records.js";

const AT = 1_700_000_000_000;
const add = (log: EventLog, actor: string, event: DomainEvent) => appendEvent(log, actor, event, AT + log.length);
const enter = (id: string, meta: Record<string, string> = {}) => addEntrant({ id, name: id, meta });

function started(): EventLog {
  const config = { score: { kind: "points" as const, target: 13 }, entrantFields: [{ key: "phone", label: "Phone" }] };
  let log = add([], "me", createTournament({ name: "Club Open", config, seed: 1, createdAt: "2026-01-01T00:00:00.000Z" }));
  for (const id of ["Ana", "Ben", "Cleo", "Dan"]) log = add(log, "me", enter(id, { phone: `06 ${id}` }));
  for (const event of startStage(replay(log), "main")) log = add(log, "me", event);
  return log;
}
const base: TournamentRecord = { log: started() };
const [first, second] = replay(base.log).matches.filter((m) => m.status === "ready").map((m) => m.id) as [string, string];
const score = (matchId: string, a: number, b: number): DomainEvent => ({
  type: "result_reported",
  matchId,
  result: { kind: "points", scores: [a, b] },
});
const results = (record: TournamentRecord | undefined) =>
  replay(record?.log ?? []).matches.filter((m) => m.result).map((m) => [m.id, m.result?.kind === "points" && m.result.scores]);

describe("one tournament scored on two devices", () => {
  it("has the scores of both, whichever puts them together", () => {
    const mine = { log: add(base.log, "me", score(first, 13, 4)) };
    const theirs = { log: add(base.log, "phone", score(second, 7, 13)) };
    const [here, there] = [mergeRecord(base, mine, theirs), mergeRecord(base, theirs, mine)];
    expect(results(here)).toEqual([[first, [13, 4]], [second, [7, 13]]]);
    expect(same(here, there)).toBe(true);
    // And without knowing what both started from.
    expect(same(mergeRecord(undefined, mine, theirs), here)).toBe(true);
  });

  it("does not bring back what one of them undid", () => {
    const wrong = add(base.log, "me", score(first, 1, 13));
    const undone = { log: base.log, undone: [wrong.at(-1)!.id] };
    const theirs = { log: add(wrong, "phone", score(second, 7, 13)) };
    const merged = mergeRecord({ log: wrong }, undone, theirs);
    expect(results(merged)).toEqual([[second, [7, 13]]]);
    expect(merged?.undone).toEqual(undone.undone);
  });

  it("shows again a score that was undone, once an older version was put back", () => {
    const scored = { log: add(base.log, "me", score(first, 13, 4)) };
    const undone = { log: base.log, undone: [scored.log.at(-1)!.id] };
    const theirs = { log: add(base.log, "phone", score(second, 7, 13)), undone: undone.undone };
    expect(results(mergeRecord(undone, scored, theirs))).toHaveLength(2);
  });

  it("keeps both events when a copied profile gave them one number", () => {
    const mine = { log: add(base.log, "me", score(first, 13, 4)) };
    const theirs = { log: add(base.log, "me", score(second, 7, 13)) };
    const merged = mergeRecord(base, mine, theirs)!;
    expect(results(merged)).toHaveLength(2);
    expect(new Set(merged.log.map((e) => e.id)).size).toBe(merged.log.length);
    // Put together again with either of the two: nothing is there twice.
    for (const one of [mine, theirs]) expect(same(mergeRecord(base, one, merged), merged)).toBe(true);
  });

  it("is never a mix of two tournaments that got the same id", () => {
    let other = add([], "phone", createTournament({ name: "Another", config: {}, seed: 2, createdAt: "2026-02-01T00:00:00.000Z" }));
    other = add(other, "phone", enter("Zoe"));
    expect(mergeRecord(undefined, base, { log: other })).toBeUndefined();
  });

  it("is set aside when both scored one fixture, but not when both entered the same score", () => {
    const mine = { log: add(base.log, "me", score(first, 13, 4)) };
    expect(mergeRecord(base, mine, { log: add(base.log, "phone", score(first, 4, 13)) })).toBeUndefined();
    expect(mergeRecord(undefined, mine, { log: add(base.log, "phone", score(first, 4, 13)) })).toBeUndefined();
    const same = { log: add(add(base.log, "phone", score(first, 13, 4)), "phone", score(second, 7, 13)) };
    expect(results(mergeRecord(base, mine, same))).toHaveLength(2);
    // Taken back here, and corrected there.
    const wrong = { log: add(base.log, "me", score(first, 1, 13)) };
    const undone = { log: base.log, undone: [wrong.log.at(-1)!.id] };
    expect(mergeRecord(wrong, undone, { log: add(wrong.log, "phone", score(first, 13, 1)) })).toBeUndefined();
  });

  it("never gives a score to other players than those who made it", () => {
    let semis = base.log;
    for (const id of [first, second]) semis = add(semis, "me", score(id, 13, 5));
    const final = replay(semis).matches.find((m) => m.status === "ready")!.id;
    const mine = { log: add(semis, "me", score(final, 13, 8)) };
    // The other side of a semifinal goes through after all.
    const theirs = { log: add(semis, "phone", score(first, 5, 13)) };
    expect(replay(mergeRecord({ log: semis }, theirs, { log: semis })!.log).matches.find((m) => m.id === final)?.result).toBeNull();
    expect(mergeRecord({ log: semis }, mine, theirs)).toBeUndefined();
    expect(mergeRecord({ log: semis }, theirs, mine)).toBeUndefined();
    // Corrected where the final was already known, the later score is cleared by the correction itself.
    let corrected = mine.log;
    for (const event of recordResult(replay(corrected), first, { kind: "points", scores: [5, 13] })) corrected = add(corrected, "me", event);
    const renamed = { log: add(mine.log, "phone", { type: "tournament_renamed", name: "Final day" }) };
    expect(labelOf(mergeRecord(mine, { log: corrected }, renamed))).toBe("Final day");
  });

  it("never brings back rules, or the sharing of a phone number, that one of them changed", () => {
    const config = replay(base.log).config;
    const shared = { ...config, entrantFields: config.entrantFields.map((f) => ({ ...f, private: false })) };
    const later = { ...shared, schedule: { ...shared.schedule, matchDurationMinutes: 35 } };
    const before = { log: add(base.log, "me", { type: "config_replaced", config: shared }) };
    // Unticked on one, while the other lays out the schedule.
    const mine = { log: add(before.log, "me", { type: "config_replaced", config }) };
    const theirs = { log: add(before.log, "phone", { type: "config_replaced", config: later }) };
    expect(mergeRecord(before, mine, theirs)).toBeUndefined();
    // One of the two only: with the scores of the other.
    const scored = { log: add(before.log, "phone", score(first, 13, 4)) };
    const both = mergeRecord(before, mine, scored);
    expect(results(both)).toHaveLength(1);
    expect(replay(both!.log).config.entrantFields[0]?.private).toBe(true);
  });

  it("is set aside when one drew by what the other changed", () => {
    const drawn = { log: base.log };
    let before = add([], "me", base.log[0]!.event);
    for (const { event } of base.log.slice(1).filter((e) => e.event.type === "entrant_added")) before = add(before, "me", event);
    const left = { log: add(before, "phone", { type: "entrant_removed", id: "Dan" }) };
    expect(mergeRecord({ log: before }, drawn, left)).toBeUndefined();
    // A late entrant is for the next draw.
    const late = { log: add(before, "phone", enter("Eve")) };
    expect(replay(mergeRecord({ log: before }, drawn, late)!.log).entrants).toHaveLength(5);
  });

  it("keeps two fields of one entrant changed apart, and sets the same one aside", () => {
    const patch = (actor: string, meta: Record<string, string>) => ({
      log: add(base.log, actor, { type: "entrant_updated", id: "Ana", patch: { meta } }),
    });
    const merged = mergeRecord(base, patch("me", { phone: "456" }), patch("phone", { club: "XYZ" }));
    expect(replay(merged!.log).entrants[0]?.meta).toEqual({ phone: "456", club: "XYZ" });
    expect(mergeRecord(base, patch("me", { phone: "456" }), patch("phone", { phone: "789" }))).toBeUndefined();
  });

  it("does not undo the replacement of one side by an earlier version", () => {
    const scored = { log: add(base.log, "me", score(first, 13, 4)) };
    const theirs = { log: add(scored.log, "phone", score(second, 7, 13)) };
    expect(mergeRecord(scored, base, theirs)).toBeUndefined();
    expect(mergeRecord(scored, theirs, base)).toBeUndefined();
  });

  it("gets back what an older link does not have", () => {
    const scored = { log: add(base.log, "me", score(first, 13, 4)) };
    const old: TournamentRecord = { log: base.log, fromLink: true };
    const theirs = { log: add(scored.log, "phone", score(second, 7, 13)) };
    const merged = mergeRecord(scored, old, theirs);
    expect(results(merged)).toHaveLength(2);
    expect(merged).not.toHaveProperty("fromLink");
  });

  it("does not bring back from an older link a score that was undone", () => {
    const scored = add(base.log, "me", score(first, 13, 5));
    const undone = { log: base.log, undone: [scored.at(-1)!.id] };
    const old: TournamentRecord = { log: scored, fromLink: true };
    const theirs = { log: add(base.log, "phone", score(second, 9, 13)), undone: undone.undone };
    for (const merged of [mergeRecord(undone, old, theirs), mergeRecord(undone, theirs, old)]) {
      expect(results(merged)).toEqual([[second, [9, 13]]]);
      expect(merged?.undone).toEqual(undone.undone);
    }
  });

  it("is set aside whole when the two contradict each other", () => {
    const rules = parseConfig({ score: { kind: "sets" } });
    const mine = { log: add(base.log, "me", { type: "config_replaced", config: rules }) };
    const theirs = { log: add(base.log, "phone", score(second, 7, 13)) };
    expect(mergeRecord(base, mine, theirs)).toBeUndefined();
  });
});

describe("a copy that came from a watch link", () => {
  const config = replay(base.log).config;
  const seen: TournamentRecord = { log: logFor(base.log, config, "watch"), watching: true };

  it("takes no private field away, and becomes the tournament that is run", () => {
    const scored = { log: add(base.log, "me", score(first, 13, 4)) };
    for (const merged of [mergeRecord(undefined, seen, scored), mergeRecord(undefined, scored, seen)]) {
      expect(replay(merged!.log).entrants[0]?.meta.phone).toBe("06 Ana");
      expect(merged).not.toHaveProperty("watching");
      expect(results(merged)).toHaveLength(1);
    }
  });

  it("brings newer rules, and leaves the private columns there", () => {
    const later = add(base.log, "phone", { type: "config_replaced", config: { ...config, schedule: { ...config.schedule, matchDurationMinutes: 20 } } });
    const newer: TournamentRecord = { log: logFor(later, replay(later).config, "watch"), watching: true };
    for (const merged of [mergeRecord(undefined, newer, base), mergeRecord(undefined, base, newer)]) {
      const after = replay(merged!.log).config;
      expect(after.schedule.matchDurationMinutes).toBe(20);
      expect(after.entrantFields).toEqual(config.entrantFields);
    }
  });

  it("stays one when no device has more", () => {
    expect(mergeRecord(undefined, seen, seen)?.watching).toBe(true);
  });
});

describe("what is shared of a tournament", () => {
  it("is nothing of what only says when it was opened", () => {
    const stored = { log: base.log, undone: undefined, watching: false, fromLink: false };
    expect(toRecord(stored)).toEqual({ log: base.log });
    expect(labelOf(toRecord(stored))).toBe("Club Open");
  });

  it("is refused when this version could not show it, or would lose some of it", () => {
    expect(isReadable(base)).toBe(true);
    for (const log of [undefined, [], [{ n: 1 }], [null], "text"]) {
      expect(isReadable(toRecord({ log, undone: undefined, watching: false, fromLink: false }))).toBe(false);
    }
    // Sent without it, the other devices would bring back what was undone.
    expect(isReadable(toRecord({ log: base.log, undone: "damaged", watching: false, fromLink: false }))).toBe(false);
    const later = add(base.log, "phone", { type: "from_a_later_version" } as unknown as DomainEvent);
    expect(isReadable({ log: later })).toBe(false);
    expect(isReadable({ ...base, notes: "of a later version" })).toBe(false);
  });
});
