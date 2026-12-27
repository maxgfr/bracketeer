/**
 * The tournaments on a storage that belongs to the user (GitHub, GitLab, Codeberg,
 * S3, WebDAV or a folder), with localkeep, which encrypts them end to end.
 *
 * It writes as one more tab would: the pages that are open hear of it the same way,
 * and put it together with what is on screen. Every change is stored as soon as it
 * is made, so nothing on screen waits to be written before `read`.
 */

import { createKeep, KeepError, type Adapter } from "localkeep";
import { readStored, replaceStored, type StoredTournamentData } from "../lib/storage.js";
import {
  dateOf,
  idOf,
  isKnown,
  isReadable,
  keyOf,
  labelOf,
  mergeRecord,
  same,
  tellsLess,
  toRecord,
  type TournamentRecord,
} from "./records.js";

export { mountPanel } from "localkeep/panel";

/** Tournaments of this device that cannot be worked out: neither sent, nor taken for deleted. */
const damaged = new Set<string>();
export const countDamaged = (): number => damaged.size;

/** What came and this version cannot show. For one sync: the next may bring what it can. */
const refused = new Set<string>();

const isLeftAlone = (key: string): boolean => damaged.has(key) || refused.has(key);

const toStored = ({ log, undone, watching, fromLink }: TournamentRecord): StoredTournamentData => ({
  log,
  undone: undone ?? [],
  watching: watching === true,
  fromLink: fromLink === true,
});

export const adapter: Adapter = {
  app: "bracketeer",
  schema: 1,
  // `replaceStored` compares in the transaction that writes.
  atomic: true,
  owns: (key) => (isLeftAlone(key) ? undefined : isKnown(key)),
  skip: isLeftAlone,
  label: (_key, value) => labelOf(value),
  date: (_key, value) => dateOf(value),
  merge: (_key, base, mine, theirs) => mergeRecord(base, mine, theirs),

  async read() {
    const records = new Map<string, unknown>();
    damaged.clear();
    for (const [id, stored] of await readStored()) {
      const record = toRecord(stored);
      if (isReadable(record)) records.set(keyOf(id), record);
      else damaged.add(keyOf(id));
    }
    return records;
  },

  async apply({ put, remove, expected, signal, wrote }) {
    // Left where it is, on both sides, and the rest done again without it.
    const unreadable = [...put].filter(([, value]) => !isReadable(value)).map(([key]) => key);
    for (const key of unreadable) refused.add(key);
    if (unreadable.length > 0) return false;

    const keys = [...put.keys(), ...remove];
    let asGiven = true;
    const written = await replaceStored(keys.map(idOf), (stored) => {
      // Disconnected, or about to be erased, while this waited for its turn.
      if (signal?.aborted) throw new KeepError("stopped");
      const here = new Map(keys.map((key) => [key, stored.get(idOf(key))]));
      const recordOf = (key: string) => {
        const one = here.get(key);
        return one && toRecord(one);
      };
      if (!keys.every((key) => same(recordOf(key), expected.get(key)))) return undefined;

      asGiven = true;
      const next = new Map<string, StoredTournamentData | undefined>(remove.map((key) => [idOf(key), undefined]));
      for (const [key, value] of put) {
        const given = value as TournamentRecord;
        const mine = recordOf(key) as TournamentRecord | undefined;
        // Removed on another device, then opened there from a link: it takes nothing away
        // from the tournament that is run here.
        const { fromLink: _fromLink, ...asked } = given;
        const kept =
          isAskedFor && !given.watching
            ? asked
            : mine && tellsLess(given, mine)
              ? (mergeRecord(undefined, mine, given) ?? mine)
              : given;
        if (!same(kept, given)) asGiven = false;
        next.set(idOf(key), toStored(kept));
      }
      return next;
    });
    if (!written) return false;
    // Not as given: read again, and sent as it is here.
    if (!asGiven) wrote?.();
    return asGiven;
  },
};

const made = createKeep({ adapter });

/**
 * Whether what is written is a version somebody asked for. It is then taken as it is, and
 * is no copy from a link any more, or this device and the others would refuse it (`tellsLess`).
 */
let isAskedFor = false;
async function askFor<T>(work: () => Promise<T>): Promise<T> {
  isAskedFor = true;
  try {
    return await work();
  } finally {
    isAskedFor = false;
  }
}

export const keep: typeof made = Object.create(made, {
  restoreCopy: { value: (id: string) => askFor(() => made.restoreCopy(id)) },
  restoreAside: { value: (id: string) => askFor(() => made.restoreAside(id)) },
  importFile: {
    value: (...given: Parameters<typeof made.importFile>) =>
      given[1]?.mode === "replace" ? askFor(() => made.importFile(...given)) : made.importFile(...given),
  },
});

keep.subscribe(({ syncing }) => {
  if (!syncing) refused.clear();
});

