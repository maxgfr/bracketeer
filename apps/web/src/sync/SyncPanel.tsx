/**
 * A copy on a storage of the user's own: localkeep's panel, in the colours of the
 * sheet (`index.css`). Nothing of it is loaded before it is asked for.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Notice } from "../components/Sheet.js";
import { loadTheme, onTheme, type ThemeChoice } from "../lib/storage.js";
import { sync } from "./switch.js";

/** The panel follows the system by itself; the switch of the masthead goes first. */
function follow(parent: HTMLElement, theme: ThemeChoice): void {
  const panel = parent.querySelector("localkeep-panel");
  if (theme === "system") panel?.removeAttribute("theme");
  else panel?.setAttribute("theme", theme);
}

export function SyncPanel({ onChange }: { onChange: (synced: boolean) => void }) {
  const [open, setOpen] = useState(sync.isSetUp);
  const [failed, setFailed] = useState(false);
  /** Tournaments of this device that cannot be read, and that the storage does not get. */
  const [leftOut, setLeftOut] = useState(0);
  const parent = useRef<HTMLDivElement>(null);
  const theme = useSyncExternalStore(onTheme, loadTheme);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let stop = () => {};
    sync.load().then(
      ({ countDamaged, keep, mountPanel }) => {
        if (!active || !parent.current) return;
        const unmount = mountPanel(parent.current, keep, { lang: "en", heading: 3 });
        follow(parent.current, loadTheme());
        const leave = keep.subscribe(({ ready, syncing, target }) => {
          if (ready) onChange(target !== undefined);
          if (!syncing) setLeftOut(target ? countDamaged() : 0);
        });
        stop = () => {
          unmount();
          leave();
        };
      },
      () => {
        if (!active) return;
        setFailed(true);
        setOpen(false);
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [open, onChange]);

  // On the panel that is there: another one would lose what is being typed in it.
  useEffect(() => {
    if (parent.current) follow(parent.current, theme);
  }, [theme]);

  return (
    <div className="space-y-4 py-4">
      <p className="text-ink-2 max-w-[68ch] text-sm leading-relaxed">
        Off unless you set it up. Your tournaments can also be kept on a storage of your own, and
        shared between your devices: GitHub, GitLab, Codeberg, S3, WebDAV, or a folder of yours,
        synced by Google Drive or iCloud for example. They are encrypted here first, private fields
        included.
      </p>
      {!open ? (
        <Button
          onClick={() => {
            setFailed(false);
            setOpen(true);
          }}
          className="min-h-11"
        >
          Set up your storage
        </Button>
      ) : null}
      {failed ? (
        <div role="alert">
          <Notice tone="warn">
            This part of Bracketeer could not be loaded. Check the connection, or reload the page.
          </Notice>
        </div>
      ) : null}
      {leftOut > 0 ? (
        <div role="status">
          <Notice tone="warn">
            {leftOut === 1 ? "One tournament" : `${leftOut} tournaments`} of this device cannot be read, and{" "}
            {leftOut === 1 ? "is" : "are"} left out of the sync.
          </Notice>
        </div>
      ) : null}
      <div ref={parent} className="empty:hidden" />
      {open ? (
        <p className="text-ink-2 max-w-[68ch] text-sm leading-relaxed">
          Each device keeps its own key for organiser links. To go live between two of yours, open an
          organiser link of one on the other.
        </p>
      ) : null}
    </div>
  );
}
