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
  replay,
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

  it("both keep the tournament they created", async () => {
    const factory = new IDBFactory();
    const a = await tab(factory);
    const b = await tab(factory);

    await a.saveLog("one", start("me", "From one tab"), { name: "From one tab", entrants: 0 });
    await b.saveLog("two", start("me", "From the other"), { name: "From the other", entrants: 0 });

    const later = await tab(factory);
    expect(later.listTournaments().map((t) => t.name).sort()).toEqual(["From one tab", "From the other"]);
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
