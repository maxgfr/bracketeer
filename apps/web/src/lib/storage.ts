/**
 * Local persistence.
 *
 * There is no server, so the browser is the only durable copy a tournament has
 * until somebody exports it or shares the link. Every write is defensive:
 * private browsing and a full quota both throw, and losing a score entry to an
 * exception thrown by the *storage* layer would be the worst possible failure.
 *
 * Event logs grow with every score, and an origin has a single localStorage
 * quota of about 5 MB, which many apps shared at the old address. So logs and
 * the list of tournaments live in IndexedDB; only small settings stay in
 * localStorage. `initStorage` opens the database and loads it into memory before
 * the first render, so reads stay synchronous; each write updates memory at once
 * and resolves to whether the browser actually stored it.
 *
 * The same tournament can be open in two tabs. Each write therefore adds to what
 * the database holds instead of replacing it, and tells the other tabs. What was
 * undone is remembered by id, or adding would bring it back.
 */

import { replay, sortLog, type EventEnvelope, type EventLog } from "@bracketeer/engine";
import { sync } from "../sync/switch.js";
import { canReplay } from "./codec.js";

const INDEX_KEY = "bracketeer.index";
const LOG_PREFIX = "bracketeer.log.";
const UNDONE_PREFIX = "bracketeer.undone.";
const ACTOR_KEY = "bracketeer.actor";
const THEME_KEY = "bracketeer.theme";

export const DB_NAME = "bracketeer";
const LOGS = "logs";
const META = "meta";

export interface StoredTournament {
  id: string;
  name: string;
  updatedAt: number;
  /** Entrant count, so the list can be useful without replaying every log. */
  entrants: number;
  /** This copy came from a watch link: it can be read here, not run. */
  watching?: boolean;
  /**
   * This copy was made from a link on a device that runs the tournament, and had it no
   * more: it may miss what was played since. For the sync.
   */
  fromLink?: boolean;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** The database and its content in memory, once `initStorage` has opened it. */
let db: {
  handle: IDBDatabase;
  index: StoredTournament[];
  logs: Map<string, EventLog>;
  channel: BroadcastChannel | null;
} | null = null;

/** Logs the browser refused to store, kept so the tab can go on with them. */
const unsaved = new Map<string, EventLog>();
/** Ids of undone events, per tournament. */
const undone = new Map<string, Set<string>>();

/** The ids undone in this tournament, here or on a device it syncs with. */
export function undoneIn(id: string): Set<string> {
  let ids = undone.get(id);
  if (!ids) {
    const stored = db ? [] : readJson<unknown>(`${UNDONE_PREFIX}${id}`, []);
    ids = new Set(Array.isArray(stored) ? (stored as string[]) : []);
    undone.set(id, ids);
  }
  return ids;
}

type StoredListener = (id: string, dropped: ReadonlySet<string>, byKeep: boolean) => void;
const listeners = new Set<StoredListener>();

/**
 * Called with a tournament's id when another tab, or a sync, changed what is stored.
 * `dropped`: ids of the events that were stored and no longer are, though nobody
 * undid them: another version of the tournament took the place of the one here.
 * `byKeep`: a sync, or a backup that was imported, did it, and not somebody in a tab.
 */
export function onStored(listener: StoredListener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function tell(id: string, dropped: ReadonlySet<string> = new Set(), byKeep = false): void {
  for (const listener of listeners) listener(id, dropped, byKeep);
}

export const contentOf = (e: EventEnvelope) => JSON.stringify([e.actor, e.lamport, e.at, e.event]);

/** The part of an event that a watch copy has too. */
export const publicOf = (e: EventEnvelope) =>
  JSON.stringify([e.actor, e.lamport, e.at, e.event], (key, value: unknown) =>
    key === "meta" || key === "entrantFields" ? undefined : value,
  );

/**
 * What two tabs know together.
 *
 * Tabs share one actor, so both can give the same number to different events. A
 * plain merge would keep one and drop the other: ours takes the next free number.
 *
 * A tab opened from a watch link holds the same events with the private fields
 * left out. That is not another version of them: the copy that has more stays.
 */
export function combineTabs(stored: EventLog, mine: EventLog, without: ReadonlySet<string>): EventLog {
  const byId = new Map(stored.filter((e) => !without.has(e.id)).map((e) => [e.id, e]));
  const known = new Set(stored.map(contentOf));
  const self = actorId();
  const clashes: EventEnvelope[] = [];
  for (const envelope of mine) {
    if (without.has(envelope.id)) continue;
    const there = byId.get(envelope.id);
    if (!there) byId.set(envelope.id, envelope);
    else if (known.has(contentOf(envelope))) continue;
    else if (publicOf(there) === publicOf(envelope)) {
      if (contentOf(envelope).length > contentOf(there).length) byId.set(envelope.id, envelope);
    } else if (envelope.actor === self) clashes.push(envelope);
  }
  let seq = highestSeq([...byId.values()], self, without);
  for (const envelope of clashes) {
    seq += 1;
    byId.set(`${self}:${seq}`, { ...envelope, id: `${self}:${seq}`, seq });
  }
  return sortLog([...byId.values()]);
}

/** The highest number an actor has used, undone events included. */
export function highestSeq(log: EventLog, actor: string, without: ReadonlySet<string>): number {
  let highest = 0;
  for (const e of log) if (e.actor === actor && e.seq > highest) highest = e.seq;
  for (const id of without) {
    if (id.startsWith(`${actor}:`)) highest = Math.max(highest, Number(id.slice(actor.length + 1)) || 0);
  }
  return highest;
}

export function sameEvents(a: EventLog, b: EventLog): boolean {
  return (
    a.length === b.length &&
    a.every((e, i) => {
      const other = b[i];
      return other !== undefined && (e === other || (e.id === other.id && contentOf(e) === contentOf(other)));
    })
  );
}

/**
 * What to store when another tab wrote in the meantime.
 *
 * Two changes that are fine alone can contradict each other: new rules in one
 * tab, a score by the old ones in the other. Kept together they would leave a
 * tournament that no longer opens, so what was stored first stays as it is.
 */
function addToStored(before: EventLog, mine: EventLog, without: Set<string>, known: readonly string[]): EventLog {
  const both = combineTabs(before, mine, without);
  if (sameEvents(both, mine) || canReplay(both) || !canReplay(before)) return both;
  without.clear();
  for (const id of known) without.add(id);
  return before;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** One transaction over both stores; false when the browser refused it. */
async function transact(
  run: (logs: IDBObjectStore, meta: IDBObjectStore) => void | Promise<void>,
): Promise<boolean> {
  if (!db) return false;
  let tx: IDBTransaction | null = null;
  try {
    tx = db.handle.transaction([LOGS, META], "readwrite");
    const finished = done(tx);
    finished.catch(() => undefined);
    await run(tx.objectStore(LOGS), tx.objectStore(META));
    await finished;
    return true;
  } catch {
    try {
      // All of it or none of it: never a log without its place in the list.
      tx?.abort();
    } catch {
      /* already over */
    }
    return false;
  }
}

/** The list as the database has it now, which another tab may have changed. */
async function changeIndex(
  meta: IDBObjectStore,
  change: (index: StoredTournament[]) => StoredTournament[],
): Promise<StoredTournament[]> {
  const stored = await request(meta.get(INDEX_KEY));
  const next = change(Array.isArray(stored) ? (stored as StoredTournament[]) : []);
  meta.put(next, INDEX_KEY);
  return next;
}

/** What a sync did to a tournament, besides adding events to it. */
interface Replaced {
  id: string;
  /** Ids of the events that are no longer stored, and that nobody undid. */
  dropped: string[];
  /** Ids that were undone here, and no longer are. */
  revived: string[];
}

/** Another tab, or a sync, wrote: read that tournament and the list again. */
async function refresh({ id, dropped, revived }: Replaced, byKeep = true): Promise<void> {
  if (!db) return;
  try {
    const tx = db.handle.transaction([LOGS, META], "readonly");
    const meta = tx.objectStore(META);
    const [log, ids, index] = await Promise.all([
      request(tx.objectStore(LOGS).get(id)),
      request(meta.get(`${UNDONE_PREFIX}${id}`)),
      request(meta.get(INDEX_KEY)),
    ]);
    if (!db) return;
    // Removed, and here again: what had been undone in it before is not what is undone in this one.
    if (Array.isArray(log) && !db.logs.has(id)) undone.delete(id);
    for (const one of revived) undoneIn(id).delete(one);
    if (Array.isArray(ids)) for (const one of ids as string[]) undoneIn(id).add(one);
    if (Array.isArray(log)) db.logs.set(id, log as EventLog);
    else db.logs.delete(id);
    if (Array.isArray(index)) db.index = index as StoredTournament[];
  } catch {
    return;
  }
  tell(id, new Set(dropped), byKeep);
}

/** Tournaments an earlier version left in localStorage (unreadable entries are left where they are). */
function legacyTournaments(): { index: StoredTournament[]; logs: Map<string, EventLog> } {
  const logs = new Map<string, EventLog>();
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(LOG_PREFIX)) keys.push(key);
    }
  } catch {
    return { index: [], logs };
  }
  for (const key of keys) {
    const log = readJson<EventLog | null>(key, null);
    if (Array.isArray(log)) logs.set(key.slice(LOG_PREFIX.length), log);
  }
  const index = readJson<unknown>(INDEX_KEY, []);
  return { index: Array.isArray(index) ? (index as StoredTournament[]) : [], logs };
}

function readAll(handle: IDBDatabase) {
  const tx = handle.transaction([LOGS, META], "readonly");
  return Promise.all([
    request(tx.objectStore(LOGS).getAllKeys()),
    request<unknown[]>(tx.objectStore(LOGS).getAll()),
    request(tx.objectStore(META).getAllKeys()),
    request<unknown[]>(tx.objectStore(META).getAll()),
  ]);
}

/**
 * Opens the database and moves anything left in localStorage into it, once.
 * Without IndexedDB (or when it fails to open) storage stays on localStorage.
 */
export async function initStorage(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<void> {
  if (db || !factory) return;
  let handle: IDBDatabase;
  let index: StoredTournament[];
  const logs = new Map<string, EventLog>();
  try {
    const open = factory.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(LOGS);
      open.result.createObjectStore(META);
    };
    handle = await request(open);
  } catch {
    return;
  }
  try {
    const [ids, values, metaKeys, metaValues] = await readAll(handle);
    ids.forEach((key, i) => logs.set(String(key), values[i] as EventLog));
    const stored: unknown = metaValues[metaKeys.indexOf(INDEX_KEY)];
    index = Array.isArray(stored) ? (stored as StoredTournament[]) : [];
    metaKeys.forEach((key, i) => {
      if (String(key).startsWith(UNDONE_PREFIX) && Array.isArray(metaValues[i])) {
        undone.set(String(key).slice(UNDONE_PREFIX.length), new Set(metaValues[i] as string[]));
      }
    });
  } catch {
    handle.close();
    return;
  }
  // A tab could write over the list another one had just added to, which left
  // the tournament stored but unreachable. Those go back on the list.
  const listed = new Set(index.map((t) => t.id));
  for (const [id, log] of logs) {
    const entry = listed.has(id) ? null : summarise(id, log);
    if (entry) index = [...index, entry];
  }

  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(DB_NAME) : null;
  if (channel) {
    channel.onmessage = ({ data }: MessageEvent<string | Replaced>) =>
      void (typeof data === "string" ? refresh({ id: data, dropped: [], revived: [] }, false) : refresh(data));
  }
  db = { handle, index, logs, channel };

  const legacy = legacyTournaments();
  if (legacy.logs.size === 0) return;
  // Both can hold scores the other does not: a start where IndexedDB would not
  // open went on in localStorage. So the two are put together.
  const moved: string[] = [];
  const written: string[] = [];
  for (const [id, log] of legacy.logs) {
    const stored = logs.get(id);
    try {
      const gone = readJson<unknown>(`${UNDONE_PREFIX}${id}`, []);
      const without = new Set([...undoneIn(id), ...(Array.isArray(gone) ? (gone as string[]) : [])]);
      const both = stored ? combineTabs(stored, log, without) : log;
      if (!stored || !sameEvents(stored, both)) {
        const entry = summarise(id, both);
        // Together they make no sense: each stays where it is.
        if (stored && !entry) continue;
        logs.set(id, both);
        written.push(id);
        index = index.map((t) => (t.id === id && entry ? { ...t, ...entry } : t));
      }
      undone.set(id, without);
      moved.push(id);
    } catch {
      continue;
    }
  }
  const known = new Set(index.map((t) => t.id));
  db.index = index = [...index, ...legacy.index.filter((t) => !known.has(t.id) && logs.has(t.id))];
  const ok = await transact((logStore, meta) => {
    for (const id of written) logStore.put(logs.get(id), id);
    for (const id of moved) if (undoneIn(id).size > 0) meta.put([...undoneIn(id)], `${UNDONE_PREFIX}${id}`);
    meta.put(index, INDEX_KEY);
  });
  // The old keys are this app's own: removed only once IndexedDB holds a copy.
  if (ok) {
    const keys = moved.flatMap((id) => [`${LOG_PREFIX}${id}`, `${UNDONE_PREFIX}${id}`]);
    for (const key of [...keys, INDEX_KEY]) {
      try {
        localStorage.removeItem(key);
      } catch {
        /* retried on the next start */
      }
    }
  }
}

/** A list entry worked out from the log itself, or null when it cannot be read. */
function summarise(id: string, log: EventLog): StoredTournament | null {
  try {
    const state = replay(log);
    if (!state.name && state.entrants.length === 0) return null;
    return {
      id,
      name: state.name || "Untitled",
      entrants: state.entrants.length,
      updatedAt: log.reduce((latest, e) => Math.max(latest, e.at), 0),
    };
  } catch {
    return null;
  }
}

/** Closes the database and forgets what was loaded (tests). */
export function closeStorage(): void {
  db?.handle.close();
  db?.channel?.close();
  db = null;
  unsaved.clear();
  undone.clear();
}

export function listTournaments(): StoredTournament[] {
  const index = db ? db.index : readJson<StoredTournament[]>(INDEX_KEY, []);
  return [...index].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadLog(id: string): EventLog | null {
  if (db) return db.logs.get(id) ?? null;
  return unsaved.get(id) ?? readJson<EventLog | null>(`${LOG_PREFIX}${id}`, null);
}

/** Whether this device only has the tournament because somebody sent a watch link. */
export function isWatching(id: string): boolean {
  return listTournaments().some((t) => t.id === id && t.watching === true);
}

/** Resolves to false when the browser refused to store it (private mode, full quota). */
export async function saveLog(
  id: string,
  log: EventLog,
  summary: Omit<StoredTournament, "id" | "updatedAt">,
): Promise<boolean> {
  const entry: StoredTournament = { id, updatedAt: Date.now(), ...summary };
  const without = undoneIn(id);
  if (db) {
    db.logs.set(id, log);
    db.index = [...db.index.filter((t) => t.id !== id), entry];
    let stored: EventLog = log;
    let changed = true;
    const ok = await transact(async (logs, meta) => {
      const [before, ids] = await Promise.all([
        request(logs.get(id)),
        request(meta.get(`${UNDONE_PREFIX}${id}`)),
      ]);
      const known = Array.isArray(ids) ? (ids as string[]) : [];
      for (const one of known) without.add(one);
      if (Array.isArray(before)) {
        stored = addToStored(before as EventLog, log, without, known);
        changed = !sameEvents(before as EventLog, stored) || known.length !== without.size;
      }
      logs.put(stored, id);
      if (without.size > 0) meta.put([...without], `${UNDONE_PREFIX}${id}`);
      const index = await changeIndex(meta, (all) => {
        // A page that came from a watch link is still open, and the tournament is run here since.
        const was = all.find((t) => t.id === id);
        if (was && !was.watching) delete entry.watching;
        if (was?.fromLink) entry.fromLink = true;
        else if (was) delete entry.fromLink;
        return [...all.filter((t) => t.id !== id), entry];
      });
      if (db) db.index = index;
    });
    if (!ok || !db) return ok;
    db.logs.set(id, stored);
    if (changed) {
      db.channel?.postMessage(id);
      sync.changed();
    }
    if (!sameEvents(stored, log)) tell(id);
    return true;
  }
  const before = readJson<EventLog | null>(`${LOG_PREFIX}${id}`, null);
  const known = readJson<string[]>(`${UNDONE_PREFIX}${id}`, []);
  const next = Array.isArray(before) ? addToStored(before, log, without, known) : log;
  const ok = writeJson(`${LOG_PREFIX}${id}`, next);
  if (!ok) {
    unsaved.set(id, log);
    return false;
  }
  unsaved.delete(id);
  if (without.size > 0) writeJson(`${UNDONE_PREFIX}${id}`, [...without]);
  if (!sameEvents(next, log)) tell(id);
  const index = readJson<StoredTournament[]>(INDEX_KEY, []).filter((t) => t.id !== id);
  index.push(entry);
  return writeJson(INDEX_KEY, index);
}

export function forgetTournament(id: string): void {
  unsaved.delete(id);
  if (db) {
    db.logs.delete(id);
    db.index = db.index.filter((t) => t.id !== id);
    void transact(async (logs, meta) => {
      logs.delete(id);
      meta.delete(`${UNDONE_PREFIX}${id}`);
      await changeIndex(meta, (all) => all.filter((t) => t.id !== id));
    }).then((ok) => {
      if (!ok) return;
      db?.channel?.postMessage(id);
      sync.changed();
    });
    return;
  }
  try {
    localStorage.removeItem(`${LOG_PREFIX}${id}`);
    localStorage.removeItem(`${UNDONE_PREFIX}${id}`);
  } catch {
    /* nothing we can do, and nothing worth interrupting the user for */
  }
  writeJson(
    INDEX_KEY,
    readJson<StoredTournament[]>(INDEX_KEY, []).filter((t) => t.id !== id),
  );
}

/** A tournament as it is stored, which may be damaged: for the sync. */
export interface StoredTournamentData {
  log: unknown;
  undone: unknown;
  watching: boolean;
  fromLink: boolean;
}

const originOf = (entry: StoredTournament | undefined) => ({
  watching: entry?.watching === true,
  fromLink: entry?.fromLink === true,
});

/** Every tournament, as the database has it now. Rejects when it cannot be read. */
export async function readStored(): Promise<Map<string, StoredTournamentData>> {
  if (!db) throw new Error("The tournaments are not in a database of this browser.");
  const [ids, logs, metaKeys, metaValues] = await readAll(db.handle);
  const meta = new Map(metaKeys.map((key, i) => [String(key), metaValues[i]]));
  const index = meta.get(INDEX_KEY);
  // It says which ones are only watched: guessed, that would be sent to the other devices.
  if (index !== undefined && !Array.isArray(index)) throw new Error("The list of tournaments cannot be read.");
  const listed = new Map(((index ?? []) as StoredTournament[]).map((t) => [t.id, t]));
  return new Map(
    ids.map((key, i) => {
      const id = String(key);
      return [id, { log: logs[i], undone: meta.get(`${UNDONE_PREFIX}${id}`), ...originOf(listed.get(id)) }];
    }),
  );
}

/**
 * Writes what a sync makes of these tournaments, in one transaction: all of it, or
 * nothing when `change` gives nothing back. In what it gives, one without a value
 * is removed. The pages that are open, here and in the other tabs, are told.
 */
export async function replaceStored(
  ids: readonly string[],
  change: (
    stored: ReadonlyMap<string, StoredTournamentData>,
  ) => ReadonlyMap<string, StoredTournamentData | undefined> | undefined,
): Promise<boolean> {
  if (!db) throw new Error("The tournaments are not in a database of this browser.");
  const tx = db.handle.transaction([LOGS, META], "readwrite");
  const finished = done(tx);
  finished.catch(() => undefined);
  const [logs, meta] = [tx.objectStore(LOGS), tx.objectStore(META)];
  const replaced: Replaced[] = [];
  try {
    const listed = await request<unknown>(meta.get(INDEX_KEY));
    let index = Array.isArray(listed) ? (listed as StoredTournament[]) : [];
    const stored = new Map<string, StoredTournamentData>();
    for (const id of ids) {
      const [log, undone] = await Promise.all([
        request<unknown>(logs.get(id)),
        request<unknown>(meta.get(`${UNDONE_PREFIX}${id}`)),
      ]);
      if (log !== undefined) stored.set(id, { log, undone, ...originOf(index.find((t) => t.id === id)) });
    }

    const changes = change(stored);
    if (!changes) return false;
    for (const [id, next] of changes) {
      const before = stored.get(id);
      const eventsBefore = Array.isArray(before?.log) ? (before.log as EventLog) : [];
      const undoneBefore = Array.isArray(before?.undone) ? (before.undone as string[]) : [];
      const entry = index.find((t) => t.id === id);
      index = index.filter((t) => t.id !== id);
      if (!next) {
        logs.delete(id);
        meta.delete(`${UNDONE_PREFIX}${id}`);
        replaced.push({ id, dropped: [], revived: [] });
        continue;
      }
      const log = next.log as EventLog;
      const undone = next.undone as string[];
      logs.put(log, id);
      if (undone.length > 0) meta.put(undone, `${UNDONE_PREFIX}${id}`);
      else meta.delete(`${UNDONE_PREFIX}${id}`);
      const { watching: _watched, fromLink: _fromLink, ...rest } = entry ?? {};
      const about = summarise(id, log) ?? { id, name: "Untitled", entrants: 0, updatedAt: 0 };
      index.push({
        ...rest,
        ...about,
        updatedAt: Math.max(entry?.updatedAt ?? 0, about.updatedAt),
        ...(next.watching ? { watching: true } : {}),
        ...(next.fromLink ? { fromLink: true } : {}),
      });
      const known = new Set([...log.map((e) => e.id), ...undone]);
      replaced.push({
        id,
        dropped: eventsBefore.map((e) => e.id).filter((one) => !known.has(one)),
        revived: undoneBefore.filter((one) => !undone.includes(one)),
      });
    }
    meta.put(index, INDEX_KEY);
    await finished;
  } catch (cause) {
    try {
      tx.abort();
    } catch {
      /* already over */
    }
    throw cause;
  }
  for (const one of replaced) {
    db?.channel?.postMessage(one);
    await refresh(one);
  }
  return true;
}

/**
 * This device's identity in the event log.
 *
 * Stable across sessions so a returning organiser's events continue their own
 * sequence rather than starting a second, competing one.
 */
export function actorId(): string {
  try {
    const existing = localStorage.getItem(ACTOR_KEY);
    if (existing) return existing;
    const created = randomId(8);
    localStorage.setItem(ACTOR_KEY, created);
    return created;
  } catch {
    return randomId(8);
  }
}

export type ThemeChoice = "system" | "light" | "dark";

export function loadTheme(): ThemeChoice {
  const stored = readJson<ThemeChoice>(THEME_KEY, "system");
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function saveTheme(choice: ThemeChoice): void {
  writeJson(THEME_KEY, choice);
  applyTheme(choice);
  for (const listener of themeListeners) listener();
}

const themeListeners = new Set<() => void>();

/** Called when the appearance is changed in this tab. */
export function onTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  return () => void themeListeners.delete(listener);
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

/** URL-safe identifier. Uses the platform's CSPRNG when it is available. */
export function randomId(length = 10): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
  const values = new Uint8Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (v) => alphabet[v % alphabet.length]).join("");
}

const KEY_PREFIX = "bracketeer.key.";

/**
 * The secret that lets a device push changes for a tournament.
 *
 * It must be *random*, not derived from the tournament id: the id travels in
 * every link including the watch one, so anything computed from it could be
 * recomputed by exactly the people it is meant to exclude. That would be a
 * password printed on the door.
 *
 * So it is generated once, kept on the device that made the tournament, and
 * handed on only inside an organiser link.
 */
export function writeKeyFor(tournamentId: string): string {
  try {
    const existing = localStorage.getItem(`${KEY_PREFIX}${tournamentId}`);
    if (existing) return existing;
    const created = randomId(16);
    localStorage.setItem(`${KEY_PREFIX}${tournamentId}`, created);
    return created;
  } catch {
    // Private browsing: the key lives for this tab only, which still lets this
    // device push and still keeps a watch link from doing so.
    return randomId(16);
  }
}

/** Remember the key that arrived in an organiser link. */
export function rememberWriteKey(tournamentId: string, key: string): void {
  try {
    localStorage.setItem(`${KEY_PREFIX}${tournamentId}`, key);
  } catch {
    /* nothing worth interrupting the organiser for */
  }
}

/** The key this device already holds, if any, without creating one. */
export function storedWriteKey(tournamentId: string): string | null {
  try {
    return localStorage.getItem(`${KEY_PREFIX}${tournamentId}`);
  } catch {
    return null;
  }
}

/** A seed for the engine's deterministic draws. */
export function randomSeed(): number {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return values[0] ?? 1;
}
