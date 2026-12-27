/**
 * What the sync writes in the database, and what the page that is open makes of it.
 */

import {
  addEntrant,
  appendEvent,
  createTournament,
  logFor,
  parseConfig,
  replay,
  startStage,
  type DomainEvent,
  type EventLog,
} from "@bracketeer/engine";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import type { Changes } from "localkeep";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { encode } from "../src/lib/codec.js";
import { actorId, forgetTournament, initStorage, isWatching, listTournaments, loadLog, readStored, saveLog, undoneIn } from "../src/lib/storage.js";
import type { TournamentRecord } from "../src/sync/records.js";
import { adapter, countDamaged, keep } from "../src/sync/sync.js";

const AT = 1_700_000_000_000;
const add = (log: EventLog, actor: string, event: DomainEvent) => appendEvent(log, actor, event, AT + log.length);
const score = (matchId: string, a: number, b: number): DomainEvent => ({
  type: "result_reported",
  matchId,
  result: { kind: "points", scores: [a, b] },
});

function started(): EventLog {
  const config = { score: { kind: "points" as const, target: 13 }, entrantFields: [{ key: "phone", label: "Phone" }] };
  let log = add([], "you", createTournament({ name: "Club Open", config, seed: 1, createdAt: "2026-01-01T00:00:00.000Z" }));
  for (const name of ["Ana", "Ben", "Cleo", "Dan"]) log = add(log, "me", addEntrant({ id: name, name, meta: { phone: `06 ${name}` } }));
  for (const event of startStage(replay(log), "main")) log = add(log, "me", event);
  return log;
}
const base = started();
const [first, second] = replay(base).matches.filter((m) => m.status === "ready").map((m) => m.id) as [string, string];
const about = { name: "Club Open", entrants: 4 };
const KEY = "tournament/t";

/** A sync that brings `put`, from what is stored now. */
async function bring(put: Record<string, unknown>, { remove = [] as string[], ...more }: Partial<Changes> = {}) {
  const now = await adapter.read();
  const keys = [...Object.keys(put), ...remove];
  const expected = new Map(keys.filter((key) => now.has(key)).map((key) => [key, now.get(key)]));
  return adapter.apply({ put: new Map(Object.entries(put)), remove, expected, ...more });
}

beforeEach(async () => {
  await initStorage(new IDBFactory());
  await saveLog("t", base, about);
});
afterEach(() => {
  window.location.hash = "#/";
});

describe("what a sync reads and writes", () => {
  it("says nothing changed when a tournament was only opened again", async () => {
    const before = await adapter.read();
    await saveLog("t", base, about);
    expect(await adapter.read()).toEqual(before);
  });

  it("writes a tournament, its undone events and its place in the list", async () => {
    const log = add(base, "phone", score(first, 13, 4));
    expect(await bring({ [KEY]: { log, undone: ["phone:9"] }, "tournament/u": { log: base, watching: true } })).toBe(true);
    expect(loadLog("t")).toEqual(log);
    expect([...undoneIn("t")]).toEqual(["phone:9"]);
    expect(isWatching("u")).toBe(true);
    // When it was last opened here is not made older by what came.
    const [listed] = listTournaments();
    expect(listed).toMatchObject({ id: "t", ...about });
    expect(listed!.updatedAt).toBeGreaterThan(AT * 1.01);
    expect((await adapter.read()).get(KEY)).toEqual({ log, undone: ["phone:9"] });

    expect(await bring({}, { remove: [KEY] })).toBe(true);
    expect(listTournaments().map((t) => t.id)).toEqual(["u"]);
    expect([...(await readStored()).keys()]).toEqual(["u"]);
  });

  it("writes nothing when a score was entered since it read, or when it was stopped", async () => {
    const before = await adapter.read();
    const mine = add(base, "me", score(first, 13, 4));
    await saveLog("t", mine, about);
    const put = new Map([[KEY, { log: add(base, "phone", score(second, 7, 13)) }], ["tournament/u", { log: base }]]);
    expect(await adapter.apply({ put, remove: [], expected: before })).toBe(false);
    await expect(bring({ "tournament/u": { log: base } }, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect([...(await readStored()).keys()]).toEqual(["t"]);
    expect(loadLog("t")).toEqual(mine);
  });

  it("neither sends nor deletes a tournament that is damaged here, and writes none that it cannot show", async () => {
    await saveLog("bad", [{ n: 1 }] as unknown as EventLog, { name: "Bad", entrants: 0 });
    expect([...(await adapter.read()).keys()]).toEqual([KEY]);
    expect(countDamaged()).toBe(1);
    expect([adapter.skip?.("tournament/bad"), adapter.owns?.("tournament/bad")]).toEqual([true, undefined]);

    const later = { log: add(base, "phone", { type: "from_a_later_version" } as unknown as DomainEvent) };
    expect(await bring({ [KEY]: later, "tournament/u": { log: base } })).toBe(false);
    expect(adapter.skip?.(KEY)).toBe(true);
    expect(loadLog("t")).toEqual(base);
    expect(loadLog("u")).toBeNull();
  });

  it("does not let a watch copy take the place of the tournament that is run here", async () => {
    const seen: TournamentRecord = { log: logFor(base, replay(base).config, "watch"), watching: true };
    // Without the mark: opened from the link by a device that holds the organiser key.
    for (const copy of [seen, { log: seen.log }]) {
      let wrote = false;
      expect(await bring({ [KEY]: copy }, { wrote: () => (wrote = true) })).toBe(false);
      expect(wrote).toBe(true);
      expect(isWatching("t")).toBe(false);
      expect(replay(loadLog("t") ?? []).entrants[0]?.meta.phone).toBe("06 Ana");
    }
  });

  it("does not let an old link take the place of what was played since", async () => {
    const scored = add(base, "phone", score(first, 13, 4));
    let wrote = false;
    await bring({ [KEY]: { log: scored } });
    expect(await bring({ [KEY]: { log: base, fromLink: true } }, { wrote: () => (wrote = true) })).toBe(false);
    expect(wrote).toBe(true);
    expect((await adapter.read()).get(KEY)).toEqual({ log: scored });
  });

  it("does not lose to an old link what was played since, in a tournament that itself came from one", async () => {
    const scored = add(base, "phone", score(first, 13, 7));
    await bring({ "tournament/v": { log: scored, fromLink: true } });
    expect(await bring({ "tournament/v": { log: base, fromLink: true } })).toBe(false);
    expect(loadLog("v")).toEqual(scored);
  });

  it("puts back a version that came from a link when it is asked for", async () => {
    const theirs = add(base, "phone", score(first, 13, 6));
    await saveLog("w", theirs, about);
    const file = await keep.exportFile();
    for (const mine of [add(base, "me", score(first, 3, 13)), base]) {
      forgetTournament("w");
      await waitFor(async () => expect((await readStored()).size).toBe(1));
      await saveLog("w", mine, { ...about, fromLink: true });
      await keep.importFile(file, { mode: "replace" });
      expect(loadLog("w")).toEqual(theirs);
      await keep.restoreCopy(keep.state.copies[0]!.id);
      expect(loadLog("w")).toEqual(mine);
      // The other devices take it for a version like any other
      expect((await adapter.read()).get("tournament/w")).not.toHaveProperty("fromLink");
    }
  });

  it("keeps a score that was undone, once its tournament was removed and put back with it", async () => {
    const scored = add(base, "me", score(first, 13, 4));
    undoneIn("t").add(scored.at(-1)!.id);
    await saveLog("t", base, about);
    forgetTournament("t");
    await waitFor(async () => expect((await readStored()).size).toBe(0));
    await bring({ [KEY]: { log: scored } });
    expect([...undoneIn("t")]).toEqual([]);
  });

  it("does not turn it back into a watch copy when a page that came from the link is still open", async () => {
    const seen = logFor(base, replay(base).config, "watch");
    await saveLog("u", seen, { ...about, watching: true });
    await bring({ "tournament/u": { log: base } });
    await saveLog("u", seen, { ...about, watching: true });
    expect(isWatching("u")).toBe(false);
  });
});

describe("the page that is open", () => {
  const open = async (tab = "") => {
    localStorage.setItem("localkeep:bracketeer", "1");
    window.location.hash = `#/t/t${tab}`;
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
  };
  const sync = async (...given: Parameters<typeof bring>) => {
    await act(async () => void (await bring(...given)));
  };

  it("shows a score that came, and keeps what is typed when it is for the same fixture", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getAllByRole("button", { name: /enter the score/i })[0]!);
    const field = screen.getByLabelText("Score for Ana");
    await user.type(field, "11");
    await sync({ [KEY]: { log: add(base, "phone", score(first, 13, 4)) } });
    expect(screen.getByLabelText("Score for Ana")).toBe(field);
    expect(field).toHaveValue("11");
    expect(screen.getByText(/another device recorded .*13.*4/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("1 played")).toBeInTheDocument();
  });

  it("does not record the score of a fixture whose players changed, and keeps what is typed", async () => {
    const user = userEvent.setup();
    let semis = base;
    for (const id of [first, second]) semis = add(semis, "me", score(id, 13, 5));
    await saveLog("t", semis, about);
    await open();
    await user.click(screen.getAllByRole("button", { name: /enter the score/i })[0]!);
    const field = screen.getAllByLabelText(/^Score for/)[0]!;
    const player = field.getAttribute("aria-label");
    await user.type(field, "13");
    await user.type(screen.getAllByLabelText(/^Score for/)[1]!, "8");
    const record = screen.getByRole("button", { name: "Record" });

    // Somebody else goes through, then nobody yet, then there is no draw at all.
    const undone = [semis.at(-1)!.id, semis.at(-2)!.id];
    const start = base.filter((e) => e.event.type !== "round_generated" && e.event.type !== "stage_started");
    for (const put of [
      { log: add(add(semis, "phone", score(first, 5, 13)), "phone", score(second, 5, 13)) },
      { log: base, undone },
      { log: start, undone: [...undone, ...base.filter((e) => !start.includes(e)).map((e) => e.id)].sort() },
    ]) {
      await sync({ [KEY]: put });
      expect(screen.getByText(/this score cannot be recorded/i)).toBeInTheDocument();
      expect(record).toBeInTheDocument();
      expect(record).toBeDisabled();
      expect(field).toHaveValue("13");
      expect(field.getAttribute("aria-label")).toBe(player);
    }
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText(/^Score for/)).toBeNull();
  });

  it("does not give the score of a pair to another partner", async () => {
    const user = userEvent.setup();
    const config = {
      score: { kind: "points" as const, target: 13 },
      entrant: { kind: "drawn_team" as const, teamSize: 2 },
      stages: [{ id: "main", kind: "swiss" as const, rounds: 3 }],
    };
    const drawn = (names: string[]) => {
      let log = add([], "you", createTournament({ name: "Club Open", config, seed: 1, createdAt: "2026-01-01T00:00:00.000Z" }));
      for (const id of names) log = add(log, "you", addEntrant({ id, name: id }));
      for (const event of startStage(replay(log), "main")) log = add(log, "you", event);
      return log;
    };
    const pairs = drawn(["Ana", "Ben", "Cleo", "Dan"]);
    await bring({ [KEY]: { log: pairs } });
    await open();
    await user.click(screen.getAllByRole("button", { name: /enter the score/i })[0]!);
    const field = screen.getAllByLabelText(/^Score for/)[0]!;
    await user.type(field, "13");
    const teams = screen.getAllByLabelText(/^Score for/).map((one) => one.getAttribute("aria-label"));
    // The partner of one of the four is another person: the lead of each side stays
    const swapped = JSON.parse(JSON.stringify(pairs).replaceAll('"Dan"', '"Eve"')) as EventLog;
    await sync({ [KEY]: { log: swapped } });
    expect(screen.getByText(/this score cannot be recorded/i)).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Score for/).map((one) => one.getAttribute("aria-label"))).toEqual(teams);
    expect(field).toBeDisabled();
  });

  it("keeps what is typed while the rules count otherwise, until they are back", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getAllByRole("button", { name: /enter the score/i })[0]!);
    const field = screen.getByLabelText("Score for Ana");
    await user.type(field, "13");
    const sets = add(base, "phone", { type: "config_replaced", config: parseConfig({ score: { kind: "sets" } }) });
    await sync({ [KEY]: { log: sets } });
    expect(screen.getByText(/this score cannot be recorded/i)).toBeInTheDocument();
    expect(field).toBeDisabled();
    await sync({ [KEY]: { log: base, undone: [sets.at(-1)!.id] } });
    expect(screen.getByLabelText("Score for Ana")).toBe(field);
    expect(field).toHaveValue("13");
    expect(field).toBeEnabled();
  });

  it("does not undo what a score recorded since on another device stands on", async () => {
    const user = userEvent.setup();
    const semis = (firstScore: [number, number]) => add(add(base, "x", score(second, 13, 5)), actorId(), score(first, ...firstScore));
    const mine = semis([13, 5]);
    const final = replay(mine).matches.find((m) => m.status === "ready")!.id;
    const scored = add(mine, "phone", score(final, 13, 9));
    await saveLog("t", mine, about);
    await open();
    await sync({ [KEY]: { log: scored } });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText(/undo was not applied/i)).toBeInTheDocument();
    expect(loadLog("t")).toEqual(scored);
  });

  it("does not undo a draw that was played on another device", async () => {
    const user = userEvent.setup();
    const me = actorId();
    const start = base.filter((e) => e.event.type !== "round_generated" && e.event.type !== "stage_started");
    let mine: EventLog = start;
    for (const event of startStage(replay(start), "main")) mine = appendEvent(mine, me, event, AT + 100);
    const scored = add(mine, "phone", score(first, 13, 9));
    await bring({ [KEY]: { log: scored } });
    await open();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText(/undo was not applied/i)).toBeInTheDocument();
    expect(screen.getByText("1 played")).toBeInTheDocument();
  });

  it("takes the version that came back after a removal, and nothing of the one still shown", async () => {
    await saveLog("t", add(base, "phone", score(first, 13, 9)), about);
    await open();
    await sync({}, { remove: [KEY] });
    const imported = add(base, "phone2", score(second, 9, 13));
    await sync({ [KEY]: { log: imported } });
    await waitFor(() => expect(screen.getByText("1 played")).toBeInTheDocument());
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect((await readStored()).get("t")?.log).toEqual(imported);
  });

  it("follows an undo made elsewhere, without a word about another version", async () => {
    const scored = add(base, "me", score(first, 13, 4));
    await saveLog("t", scored, about);
    await open();
    expect(screen.getByText("1 played")).toBeInTheDocument();
    await sync({ [KEY]: { log: base, undone: [scored.at(-1)!.id] } });
    expect(screen.queryByText("1 played")).toBeNull();
    expect(screen.queryByText(/another version of this tournament/i)).toBeNull();
    expect(loadLog("t")).toEqual(base);
  });

  it("says that its tournament was removed, and stores it again only when asked", async () => {
    const user = userEvent.setup();
    await open();
    await sync({}, { remove: [KEY] });
    expect(screen.getByText(/this tournament was removed/i)).toBeInTheDocument();
    expect(loadLog("t")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(loadLog("t")).toEqual(base));
    expect(screen.queryByText(/this tournament was removed/i)).toBeNull();

    // So does a change made on it.
    await sync({}, { remove: [KEY] });
    await user.click(screen.getByRole("link", { name: "Entrants" }));
    await user.type(screen.getByLabelText(/^Names/), "Eve");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(replay(loadLog("t") ?? []).entrants).toHaveLength(5));
  });

  it("keeps a draft on screen, and does not store the tournament again for it, once removed", async () => {
    const user = userEvent.setup();
    await open("/entrants");
    const name = () => screen.getByDisplayValue(/^Ana/);
    await user.type(name(), "bel");
    await sync({}, { remove: [KEY] });
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    seen.mockRestore();
    await user.click(screen.getByRole("heading", { level: 1 }));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(name()).toHaveValue("Anabel");
    expect((await readStored()).size).toBe(0);
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(replay(loadLog("t") ?? []).entrants[0]?.name).toBe("Anabel"));
  });

  it("says so too when a backup took it away with the sync off", async () => {
    await open();
    localStorage.removeItem("localkeep:bracketeer");
    await sync({}, { remove: [KEY] });
    expect(screen.getByText(/this tournament was removed/i)).toBeInTheDocument();
  });

  it("remembers that a tournament came back from a link, whoever holds its key", async () => {
    localStorage.setItem("bracketeer.key.v", "secret");
    window.location.hash = `#/t/v?d=${encode(base)}`;
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    await waitFor(async () => expect((await adapter.read()).get("tournament/v")).toEqual({ log: base, fromLink: true }));
    expect(isWatching("v")).toBe(false);
  });

  it("changes one custom field of an entrant, and leaves the others to who edits them", async () => {
    const user = userEvent.setup();
    await saveLog("t", add(base, "me", { type: "entrant_updated", id: "Ana", patch: { meta: { club: "ABC" } } }), about);
    await open("/entrants");
    await user.type(screen.getByLabelText("Phone for Ana"), "1{Enter}");
    await waitFor(() =>
      expect(loadLog("t")?.at(-1)?.event).toEqual({ type: "entrant_updated", id: "Ana", patch: { meta: { phone: "06 Ana1" } } }),
    );
  });

  it("does not put its events back when another version takes the place of its own", async () => {
    await saveLog("t", add(base, "me", { type: "config_replaced", config: parseConfig({ score: { kind: "sets" } }) }), about);
    await open();
    const theirs = add(base, "phone", score(second, 7, 13));
    await sync({ [KEY]: { log: theirs } });
    expect(screen.getByText(/another version of this tournament/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("1 played")).toBeInTheDocument());
    expect((await readStored()).get("t")?.log).toEqual(theirs);
  });

  it("lays out the schedule with what came for the fields nobody typed in", async () => {
    const user = userEvent.setup();
    await open("/calendar");
    await user.type(screen.getByLabelText(/courts/i), "Hall");
    const config = replay(base).config;
    const schedule = { ...config.schedule, matchDurationMinutes: 45 };
    await sync({ [KEY]: { log: add(base, "phone", { type: "config_replaced", config: { ...config, schedule } }) } });
    expect(screen.getByLabelText(/minutes per fixture/i)).toHaveValue("45");
    await user.click(screen.getByRole("button", { name: /lay out/i }));
    const after = replay(loadLog("t") ?? []).config.schedule;
    expect(after.matchDurationMinutes).toBe(45);
    expect(after.venues.map((v) => v.name)).toEqual(["Hall"]);
  });

  it("removes from the list a tournament that was removed elsewhere, and says where a removal goes", async () => {
    const user = userEvent.setup();
    localStorage.removeItem("localkeep:bracketeer");
    await saveLog("u", base, { ...about, name: "Other" });
    window.location.hash = "#/";
    render(<App />);
    expect(await screen.findByRole("button", { name: "Remove Other from this device" })).toBeInTheDocument();
    // Set up in another tab since.
    localStorage.setItem("localkeep:bracketeer", "1");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "localkeep:bracketeer", newValue: "1" })));
    await sync({}, { remove: [KEY] });
    expect(screen.queryByRole("link", { name: "Club Open" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove Other from all your devices" }));
    // Nothing went there yet.
    expect(screen.getByText(/^Other was removed from this device/)).toHaveTextContent(/at the next sync/);
  });
});
