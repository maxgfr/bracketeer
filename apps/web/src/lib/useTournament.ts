/**
 * The store.
 *
 * One log in, one state out. Everything the interface does is `dispatch(event)`,
 * which appends to the log, persists it, and lets replay produce the new state.
 * There is no second source of truth to fall out of step, and no mutation for a
 * peer's arriving events to conflict with.
 */

import {
  computeRatings,
  mergeLogs,
  ratingValues,
  replay,
  appendEvent,
  teamsOf,
  type DomainEvent,
  type EventLog,
  type TournamentState,
} from "@bracketeer/engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sync } from "../sync/switch.js";
import { readResults } from "./codec.js";
import {
  actorId,
  combineTabs,
  highestSeq,
  isWatching,
  loadLog,
  onStored,
  rememberWriteKey,
  sameEvents,
  saveLog,
  storedWriteKey,
  undoneIn,
  writeKeyFor,
} from "./storage.js";

export interface TournamentStore {
  id: string;
  /**
   * The secret that lets a device push changes over live sync. It travels only
   * in an organiser link, so a watch link can read what arrives and cannot send
   * anything anybody else will accept.
   */
  writeKey: string;
  /** False when this device opened a watch link: it can look, not push. */
  canPush: boolean;
  /** This copy came from a watch link and nothing else: it shows, it does not record. */
  readOnly: boolean;
  log: EventLog;
  state: TournamentState;
  ratings: Map<string, number>;
  /** Append events and persist. */
  dispatch: (events: DomainEvent | DomainEvent[]) => void;
  /** Merge a log arriving from a peer, with the ids of the events it has undone. */
  absorb: (incoming: EventLog, undone?: readonly string[]) => void;
  /** Take back everything the last press did, on every device in the room. */
  undo: () => void;
  canUndo: boolean;
  /** The last change, or the last undo, was left out: the tournament could not be worked out with it. */
  refused: "change" | "undo" | null;
  /** How many times something was undone on this page. */
  undos: number;
  /** False when the browser refused to persist — private mode, or a full quota. */
  persisted: boolean;
  /** Removed elsewhere while it is on this page: what is shown is stored nowhere. */
  removed: boolean;
  /** Stores it again after that. */
  keep: () => void;
  /** A sync put another version in the place of the one that was on this page. */
  replaced: boolean;
  actor: string;
}

/** Replaying is the expensive part, so each log is replayed once. */
const states = new WeakMap<EventLog, TournamentState>();
function stateOf(log: EventLog): TournamentState {
  let state = states.get(log);
  if (!state) {
    state = replay(log);
    states.set(log, state);
  }
  return state;
}

/** Rules can contradict what was already recorded, and then there is no state to show. */
function canReplay(log: EventLog): boolean {
  try {
    readResults(stateOf(log));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether every score stays with the players who made it. Another device may have recorded
 * one since, on the draw or the winner that an undo takes back.
 */
function keepsScores(before: EventLog, after: EventLog): boolean {
  if (!canReplay(after)) return true; // `change` refuses it
  const kept = new Set(after.map((e) => e.id));
  const scored = new Set(before.flatMap((e) => (e.event.type === "result_reported" && kept.has(e.id) ? [e.event.matchId] : [])));
  const [was, is] = [stateOf(before), stateOf(after)];
  return was.matches.every((match) => {
    if (!match.result || !scored.has(match.id)) return true;
    const now = is.matches.find((m) => m.id === match.id);
    return now !== undefined && JSON.stringify(teamsOf(is, now)) === JSON.stringify(teamsOf(was, match));
  });
}

/** The events one press of a button produced: they carry the same time. */
function lastPress(log: EventLog, actor: string): EventLog {
  const mine = log.filter((e) => e.actor === actor && e.event.type !== "tournament_created");
  const last = mine[mine.length - 1];
  return last ? mine.filter((e) => e.at === last.at) : [];
}

export function useTournament(
  id: string,
  fromLink?: EventLog,
  /** The key from the address, when the link carried one. */
  keyFromLink?: string,
  /** Ids of the events that had been undone when the link was made. */
  undoneInLink: readonly string[] = [],
): TournamentStore {
  const actor = useMemo(() => actorId(), []);

  /**
   * The key this device holds. An organiser link hands one over, and it is kept
   * so the device stays an organiser on the next visit. Otherwise: whoever made
   * the tournament here already has one, and anybody else has none.
   */
  /**
   * Who is holding this.
   *
   *   · Arrived by watch link — carries the tournament, no key: read-only.
   *   · Arrived by organiser link — carries a key: keep it, and push.
   *   · Opened it directly — it is on this device because you made it or
   *     imported it, so it is yours.
   *
   * The middle case is why the key is remembered: the next visit has no key in
   * the address, and demoting a helper to a spectator overnight would be worse
   * than useless.
   */
  const [{ writeKey, canPush, readOnly, believes }] = useState(() => {
    if (keyFromLink) {
      const before = storedWriteKey(id);
      rememberWriteKey(id, keyFromLink);
      const believes = before === null || before === keyFromLink;
      return { writeKey: keyFromLink, canPush: true, readOnly: false, believes };
    }

    const held = storedWriteKey(id);
    if (held) return { writeKey: held, canPush: true, readOnly: false, believes: false };

    // A copy that came by watch link stays one on the next visit, when the
    // address no longer says so.
    const watching = isWatching(id);
    // A link that carried the tournament but no key is somebody watching.
    if (watching || (fromLink && fromLink.length > 0)) {
      const readOnly = watching || loadLog(id) === null;
      return { writeKey: "", canPush: false, readOnly, believes: readOnly };
    }

    return { writeKey: writeKeyFor(id), canPush: true, readOnly: false, believes: false };
  });

  /**
   * A link and a local copy are merged, never one chosen over the other.
   *
   * Taking the link's word for it loses work: two people running the same
   * tournament from the same link, one enters three scores, then re-opens the
   * link somebody pasted in a chat an hour ago — and their scores are gone.
   * Taking the local copy's word is the mirror of the same mistake.
   *
   * Merging is always safe here. The log is an append-only set of immutable
   * events with a total order, so the union is exactly what both devices should
   * have, and no event can be lost by it.
   *
   * What was undone here stays undone, whatever an older link still carries. What
   * was undone elsewhere goes from a copy that only watches, or when the link
   * carries this tournament's own key: anybody can write a link, and it must not
   * take scores away from the person who runs the tournament.
   *
   * And an organiser link fills in the private fields a watch link had left out:
   * same events, so its version of everybody else's goes first.
   */
  const [log, setLog] = useState<EventLog>(() => {
    const local = loadLog(id) ?? [];
    const link = fromLink ?? [];
    const merged = keyFromLink
      ? mergeLogs(local.filter((e) => e.actor === actor), mergeLogs(link, local))
      : mergeLogs(local, link);
    const gone = believes ? undoneInLink.filter((one) => !one.startsWith(`${actor}:`)) : [];
    const without = new Set([...undoneIn(id), ...gone]);
    const next = merged.filter((e) => !without.has(e.id));
    if (!canReplay(next)) return local;
    for (const one of gone) undoneIn(id).add(one);
    return next;
  });
  /** Not on this device any more, or yet, and a link is all there is of it: it may be an old one. */
  const fromOldLink = useRef(log.length > 0 && loadLog(id) === null && (fromLink?.length ?? 0) > 0);
  const [persisted, setPersisted] = useState(true);
  const [refused, setRefused] = useState<"change" | "undo" | null>(null);
  const [undos, setUndos] = useState(0);
  const [replaced, setReplaced] = useState(false);
  const [removed, setRemoved] = useState(false);
  /** The same, for what must know at once. Only a change made on this page stores it again. */
  const gone = useRef(false);
  const comeBack = useCallback(() => {
    gone.current = false;
    setRemoved(false);
  }, []);

  /** The log every change starts from, so two in one go cannot overwrite each other. */
  const current = useRef(log);
  const change = useCallback((next: EventLog): boolean => {
    if (!canReplay(next)) return false;
    current.current = next;
    setLog(next);
    return true;
  }, []);

  const state = stateOf(log);
  const ratings = useMemo(() => ratingValues(computeRatings(state)), [state]);

  // Persist whenever the log changes, including changes arriving from a peer.
  const lastSaved = useRef<EventLog | null>(null);
  useEffect(() => {
    if (gone.current || log.length === 0 || lastSaved.current === log) return;
    lastSaved.current = log;
    void saveLog(id, log, {
      name: state.name || "Untitled",
      entrants: state.entrants.length,
      ...(readOnly ? { watching: true } : fromOldLink.current ? { fromLink: true } : {}),
    }).then(setPersisted);
    fromOldLink.current = false;
  }, [id, log, state.name, state.entrants.length, readOnly, removed]);

  const keep = useCallback(() => {
    lastSaved.current = null;
    comeBack();
  }, [comeBack]);

  // The same tournament open in another tab, or changed by a sync.
  useEffect(
    () =>
      onStored((changed, dropped, byKeep) => {
        if (changed !== id) return;
        const wasGone = gone.current;
        gone.current = (byKeep || sync.isSetUp()) && loadLog(id) === null;
        setRemoved(gone.current);
        if (gone.current) return;
        const kept = current.current.filter((e) => !dropped.has(e.id));
        if (kept.length < current.current.length) setReplaced(true);
        // Here again: what was still shown is not stored with it, unless it was asked for.
        const mine = wasGone ? [] : kept;
        const next = combineTabs(loadLog(id) ?? [], mine, undoneIn(id));
        if (sameEvents(next, current.current) || change(next)) return;
        // The two contradict each other. What is stored was there first, and the
        // change made here is not in it.
        if (change(loadLog(id) ?? [])) setRefused("change");
      }),
    [id, change],
  );

  const dispatch = useCallback(
    (events: DomainEvent | DomainEvent[]) => {
      const list = Array.isArray(events) ? events : [events];
      if (readOnly || list.length === 0) return;
      // One time for the whole press, which is what undo takes back.
      const at = Date.now();
      let next = current.current;
      const used = highestSeq(next, actor, undoneIn(id));
      for (const event of list) next = appendEvent(next, actor, event, at, used);
      const taken = change(next);
      setRefused(taken ? null : "change");
      if (!taken) return;
      comeBack();
      setReplaced(false);
    },
    [id, actor, change, comeBack, readOnly],
  );

  const absorb = useCallback(
    (incoming: EventLog, gone: readonly string[] = []) => {
      const without = undoneIn(id);
      for (const one of gone) without.add(one);
      const merged = mergeLogs(current.current, incoming).filter((e) => !without.has(e.id));
      // Nothing new: keep the existing array so React skips the re-render.
      if (!sameEvents(merged, current.current)) change(merged);
    },
    [id, change],
  );

  const undo = useCallback(() => {
    const taken = new Set(lastPress(current.current, actor).map((e) => e.id));
    if (taken.size === 0) return;
    const next = current.current.filter((e) => !taken.has(e.id));
    if (!keepsScores(current.current, next)) {
      setRefused("undo");
      return;
    }
    if (!change(next)) return;
    comeBack();
    for (const one of taken) undoneIn(id).add(one);
    setRefused(null);
    setUndos((n) => n + 1);
  }, [id, actor, change, comeBack]);

  const canUndo = useMemo(() => lastPress(log, actor).length > 0, [log, actor]);

  return {
    id,
    writeKey,
    // Holding the key, or having made this tournament here, is what allows it.
    canPush,
    readOnly,
    log,
    state,
    ratings,
    dispatch,
    absorb,
    undo,
    canUndo,
    refused,
    undos,
    persisted,
    removed,
    keep,
    replaced,
    actor,
  };
}
