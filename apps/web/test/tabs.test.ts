/**
 * The same browser, twice.
 *
 * An organiser with the draw open in one tab and the table in another is the
 * ordinary case, and the two share one database and one identity. Each "tab"
 * here is its own copy of the storage module, over the same IndexedDB.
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
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";

type Storage = typeof import("../src/lib/storage.js");
const tabs: Storage[] = [];

async function tab(factory: IDBFactory): Promise<Storage> {
  vi.resetModules();
  const storage = (await import("../src/lib/storage.js")) as Storage;
  await storage.initStorage(factory);
  tabs.push(storage);
  return storage;
}

afterEach(() => {
  for (const one of tabs.splice(0)) one.closeStorage();
});

const AT = 1_700_000_000_000;
const about = { name: "Club Open", entrants: 0 };

function start(actor: string, name = "Club Open"): EventLog {
  return appendEvent([], actor, createTournament({ name, config: {}, seed: 1, createdAt: "2026-01-01T00:00:00.000Z" }), AT);
}

const enter = (id: string): DomainEvent => addEntrant({ id, name: id });

describe("two tabs", () => {
  it("both keep what they added to the same tournament", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    const base = start(a.actorId());
    await a.saveLog("t", base, about);
    const b = await tab(factory);

    // Both start from the same log, so both give their event the same number.
    await a.saveLog("t", appendEvent(base, a.actorId(), enter("Marie"), AT + 1), about);
    await b.saveLog("t", appendEvent(base, b.actorId(), enter("Luc"), AT + 2), about);

    const later = await tab(factory);
    const names = replay(later.loadLog("t") ?? []).entrants.map((e) => e.name);
    expect(names.sort()).toEqual(["Luc", "Marie"]);
  });

  it("never store together what cannot be worked out together", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    const me = a.actorId();
    let base = start(me);
    for (const id of ["Ana", "Ben", "Cleo", "Dan"]) base = appendEvent(base, me, enter(id), AT);
    for (const event of startStage(replay(base), "main")) base = appendEvent(base, me, event, AT);
    await a.saveLog("t", base, about);
    const b = await tab(factory);

    // Each change is fine alone: other rules in one tab, a score by the old ones in the other.
    const rules = parseConfig({ score: { kind: "sets" } });
    await a.saveLog("t", appendEvent(base, me, { type: "config_replaced", config: rules }, AT + 1), about);
    const match = replay(base).matches.find((m) => m.status === "ready")!.id;
    const scored = appendEvent(base, me, { type: "result_reported", matchId: match, result: { kind: "points", scores: [13, 4] } }, AT + 2);
    await b.saveLog("t", scored, about);

    const later = await tab(factory);
    const state = replay(later.loadLog("t") ?? []);
    expect(state.config.score.kind).toBe("sets");
    expect(state.matches.every((m) => m.result === null)).toBe(true);
    // And the tab whose change was left out has what is stored.
    expect(b.sameEvents(b.loadLog("t") ?? [], later.loadLog("t") ?? [])).toBe(true);
  });

  it("both keep the tournament they created", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    const b = await tab(factory);

    await a.saveLog("one", start("me", "From one tab"), { name: "From one tab", entrants: 0 });
    await b.saveLog("two", start("me", "From the other"), { name: "From the other", entrants: 0 });

    const later = await tab(factory);
    expect(later.listTournaments().map((t) => t.name).sort()).toEqual(["From one tab", "From the other"]);
  });

  it("does not lose the private fields to a tab that came from a watch link", async () => {
    const phone = JSON.stringify("0612345678");
    const config = { entrantFields: [{ key: "phone", label: "Phone" }] };
    let full = appendEvent([], "organiser", createTournament({ name: "Club Open", config, seed: 1, createdAt: "2026-01-01T00:00:00.000Z" }), AT);
    full = appendEvent(full, "organiser", addEntrant({ id: "marie", name: "Marie", meta: { phone: "0612345678" } }), AT + 1);
    const seen = logFor(full, replay(full).config, "watch");
    expect(JSON.stringify(seen)).not.toContain(phone);

    const factory = new IDBFactory();
    const watching = await tab(factory);
    await watching.saveLog("t", seen, { ...about, watching: true });
    const helping = await tab(factory);
    await helping.saveLog("t", full, about);
    // The first tab is still open, and writes what it knows.
    await watching.saveLog("t", seen, { ...about, watching: true });

    const later = await tab(factory);
    expect(replay(later.loadLog("t") ?? []).entrants[0]?.meta.phone).toBe("0612345678");
    // And it takes in what it did not have.
    expect(watching.sameEvents(watching.combineTabs(full, seen, new Set()), seen)).toBe(false);
  });

  it("forgets one tournament without taking the other tab's off the list", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    await a.saveLog("one", start("me"), about);
    const b = await tab(factory);
    await b.saveLog("two", start("me"), about);
    a.forgetTournament("one");

    const later = await tab(factory);
    expect(later.listTournaments().map((t) => t.id)).toEqual(["two"]);
  });
});

describe("a start where the database would not open", () => {
  it("does not lose the scores that went to localStorage meanwhile", async () => {
    const factory = new IDBFactory();
    const before = await tab(factory);
    const me = before.actorId();
    const base = appendEvent(start(me), me, enter("Undone"), AT + 1);
    await before.saveLog("t", base, about);
    // The same tournament goes on without IndexedDB, from an organiser link.
    localStorage.setItem("bracketeer.log.t", JSON.stringify(appendEvent(start(me), "helper", enter("Marie"), AT + 2)));
    localStorage.setItem("bracketeer.undone.t", JSON.stringify([`${me}:2`]));

    const later = await tab(factory);
    expect(replay(later.loadLog("t") ?? []).entrants.map((e) => e.name)).toEqual(["Marie"]);
    expect(later.listTournaments()).toMatchObject([{ id: "t", entrants: 1 }]);
    expect(localStorage.getItem("bracketeer.log.t")).toBeNull();

    // And the next start reads the same from the database alone.
    const again = await tab(factory);
    expect(replay(again.loadLog("t") ?? []).entrants.map((e) => e.name)).toEqual(["Marie"]);
    expect(again.undoneIn("t").has(`${me}:2`)).toBe(true);
  });
});

describe("a tournament an earlier version dropped from the list", () => {
  it("is listed again, because its log is still there", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    await a.saveLog("lost", start("me", "Spring Open"), { name: "Spring Open", entrants: 0 });
    await new Promise<void>((resolve, reject) => {
      const open = factory.open("bracketeer", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("meta", "readwrite");
        tx.objectStore("meta").put([], "bracketeer.index");
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
    });

    const later = await tab(factory);
    expect(later.listTournaments().map((t) => t.name)).toEqual(["Spring Open"]);
  });
});
