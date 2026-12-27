/**
 * Whether the tournaments are also kept on a storage of the user's own.
 *
 * Everything else about it (`sync.ts`, and localkeep behind it) is loaded once it
 * is set up, or when its panel is opened. While it is off, the app starts and
 * works as if none of it existed. Not to be confused with `PeerBar.tsx`, which is
 * several devices in one room.
 */

import { syncSwitch } from "localkeep/switch";

export const sync = syncSwitch("bracketeer", () => import("./sync.js"));
