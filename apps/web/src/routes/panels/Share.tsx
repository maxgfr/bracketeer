/**
 * Sharing.
 *
 * One idea, not two. You always share a *link*; live is an option on that link,
 * and who the link is for decides what it carries. A "Go live" button beside a
 * separate "Share" button asked the organiser to work out the relationship
 * between them, and the answer — you cannot go live *instead* of sharing — was
 * not obvious from either.
 *
 * So the question this page asks first is: who is this for?
 *
 *   · Somebody watching gets the results with private fields stripped out and
 *     no key, so they cannot push changes to anybody and cannot join live sync.
 *   · Somebody helping run it gets everything, and can enter scores.
 *
 * The link itself is built by `lib/share.ts`, which the control strip's copy
 * button also calls. This page used to assemble its own URL and so did that
 * button, and they disagreed — the convenient one skipped redaction entirely.
 */

import {
  entrantsWithPrivateData,
  hasPrivateValues,
  logFor,
  privateKeysIn,
  toJsonFile,
  type Audience,
} from "@bracketeer/engine";
import { useMemo, useState } from "react";
import { Button, Field, inputClass, Notice, Section } from "../../components/Sheet.js";
import { embedLink, embedSnippet, shareLink } from "../../lib/share.js";
import { undoneIn } from "../../lib/storage.js";
import type { PeerState } from "../../sync/PeerBar.js";
import { slug } from "./Calendar.js";
import type { Store } from "../Tournament.js";

export function SharePanel({ store, peers }: { store: Store; peers: PeerState }) {
  const { state, log, id } = store;
  const [audience, setAudience] = useState<Audience>("watch");
  const [copied, setCopied] = useState<string | null>(null);

  const secret = useMemo(() => privateKeysIn(log, state.config), [log, state.config]);
  const holdsPrivate = useMemo(() => hasPrivateValues(log, secret), [log, secret]);
  const affected = useMemo(() => entrantsWithPrivateData(log, secret), [log, secret]);

  const link = useMemo(
    () =>
      shareLink({
        id,
        log,
        config: state.config,
        audience,
        writeKey: store.writeKey,
        live: peers.status === "live",
        undone: undoneIn(id),
      }),
    [id, log, state.config, audience, store.writeKey, peers.status],
  );
  const embed = useMemo(() => embedLink(id, log, state.config), [id, log, state.config]);

  const shareUrl = link.url;
  const embedUrl = embed.url;
  const encoded = link.encoded;
  const verdict = link.verdict;

  const copy = async (value: string, which: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  };

  const download = (whole: boolean) => {
    const audienceOf: Audience = whole ? "run" : "watch";
    const blob = new Blob(
      [toJsonFile(logFor(log, state.config, audienceOf), new Date().toISOString())],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slug(state.name)}${whole ? "" : ".public"}.bracketeer.json`;
    anchor.click();
    // Safari may still be reading it when the click returns.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  /** The copies that last. They are there whether or not the tournament fits in a link. */
  const copies = (
    <>
      <Button onClick={() => download(audience === "run")}>Download as a file</Button>
      <Button onClick={() => window.print()}>Print the sheet</Button>
    </>
  );

  return (
    <div className="space-y-12">
      <Section
        label="Who is this for?"
        meta={encoded ? `${(encoded.length / 1024).toFixed(1)} kB` : undefined}
      >
        <div role="radiogroup" aria-label="Who is this for?" className="pt-3">
          <AudienceChoice
            value="watch"
            current={audience}
            onChange={setAudience}
            title="Someone watching"
            detail={
              secret.length > 0
                ? `Results, tables and the calendar. ${secret.join(" and ")} ${
                    secret.length === 1 ? "is" : "are"
                  } removed, and they cannot enter scores.`
                : "Results, tables and the calendar. They cannot enter scores."
            }
          />
          {/* Only a device holding the key can hand it on. */}
          {store.canPush ? (
            <AudienceChoice
              value="run"
              current={audience}
              onChange={setAudience}
              title="Someone helping run it"
              detail="Everything, including private fields, and they can enter scores from their own phone."
            />
          ) : null}
        </div>

        {verdict === "too_long" ? (
          <div className="pt-4">
            <Notice tone="warn">
              This tournament has grown too large to put in a link. Send the file below instead.
            </Notice>
            <div className="mt-3 flex flex-wrap items-center gap-3">{copies}</div>
          </div>
        ) : (
          <div className="pt-5">
            <Field label={audience === "watch" ? "Watch link" : "Organiser link"}>
              <input
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className={`${inputClass} font-mono text-xs`}
              />
            </Field>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => void copy(shareUrl, "link")}>
                {copied === "link" ? "Copied" : "Copy link"}
              </Button>
              {copies}
            </div>

            {audience === "run" ? (
              <div className="mt-4">
                <Notice tone="warn">
                  This one lets whoever opens it enter scores. Send it to the people helping you,
                  not to the room.
                </Notice>
              </div>
            ) : null}

            {audience === "watch" && holdsPrivate ? (
              <div className="mt-4">
                <Notice>
                  {affected.length} entrant{affected.length === 1 ? "'s" : "s'"} private{" "}
                  {secret.join(" and ")} {secret.length === 1 ? "is" : "are"} not in this link at
                  all — not hidden inside it. Whoever opens it has no way to read what was never
                  sent.
                </Notice>
              </div>
            ) : null}

            {verdict === "long" ? (
              <div className="mt-4">
                <Notice tone="warn">
                  This link is long. It works pasted into a browser, but some chat apps cut long
                  links in half — send the file if it has to survive a group chat.
                </Notice>
              </div>
            ) : null}
          </div>
        )}
      </Section>

      <Section label="Live" meta={peers.status === "live" ? "On" : "Off"}>
        <p className="text-ink-2 max-w-[68ch] py-4 text-sm leading-relaxed">
          With this on, every device holding an organiser link updates the same tournament at once,
          and a score entered on one appears on the others within seconds. A device that drops out
          catches up when it returns. This is only between organiser links: a watch link cannot
          join, and cannot see what is being said. Spectators get the link or the file.
        </p>

        <Notice>
          There is no server behind this. Devices find each other through public relays we do not
          control, and it only works while at least one of you has the page open. Some networks
          block it entirely. The link and the file above are the copies that last.
        </Notice>

        <div className="flex flex-wrap items-center gap-3 py-5">
          {!store.canPush ? (
            <span className="text-ink-2 text-sm">
              This device opened a watch link, so it cannot join. Live sync needs an organiser link.
            </span>
          ) : peers.status === "off" || peers.status === "unavailable" ? (
            <Button variant="primary" onClick={peers.start}>
              Turn on live
            </Button>
          ) : (
            <Button onClick={peers.stop}>Turn off</Button>
          )}
          {peers.status === "connecting" ? (
            <span className="text-ink-2 text-sm">Looking for other devices…</span>
          ) : null}
          {peers.status === "live" ? (
            <span className="text-ink-2 text-sm">
              {peers.count === 0
                ? "On. Send an organiser link from above — nobody else is here yet."
                : `Connected to ${peers.count} other device${peers.count === 1 ? "" : "s"}.`}
            </span>
          ) : null}
        </div>

        {peers.error ? <Notice tone="warn">{peers.error}</Notice> : null}
      </Section>

      <Section label="Embed" meta="Read-only">
        <p className="text-ink-2 max-w-[68ch] py-4 text-sm leading-relaxed">
          Put the results on a club website. The embedded view has no controls and no navigation,
          and carries the same redaction as the watch link.
        </p>
        {embed.verdict !== "too_long" ? (
          <>
            <Field label="Paste into your page">
              <textarea
                readOnly
                rows={3}
                value={embedSnippet(embedUrl, state.name)}
                onFocus={(e) => e.currentTarget.select()}
                className={`${inputClass} resize-y font-mono text-xs`}
              />
            </Field>
            <div className="mt-3">
              <Button onClick={() => void copy(embedSnippet(embedUrl, state.name), "embed")}>
                {copied === "embed" ? "Copied" : "Copy embed code"}
              </Button>
            </div>
          </>
        ) : (
          <Notice tone="warn">This tournament is too large to embed by link.</Notice>
        )}
      </Section>
    </div>
  );
}

function AudienceChoice({
  value,
  current,
  onChange,
  title,
  detail,
}: {
  value: Audience;
  current: Audience;
  onChange: (value: Audience) => void;
  title: string;
  detail: string;
}) {
  const selected = value === current;

  return (
    <label
      className={`border-rule flex cursor-pointer items-start gap-3 border-b py-3 transition-colors ${
        selected ? "bg-paper-sunk" : "hover:bg-paper-sunk"
      } has-focus-visible:outline-focus has-focus-visible:outline-2 has-focus-visible:outline-offset-2`}
    >
      <input
        type="radio"
        name="audience"
        value={value}
        checked={selected}
        onChange={() => onChange(value)}
        className="sr-only"
      />
      <span
        aria-hidden
        className={`mt-1.5 inline-block size-2.5 shrink-0 rounded-[1px] ${
          selected ? "bg-signal" : "border-rule-strong border opacity-40"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span
          className={`block text-sm ${selected ? "text-ink font-semibold" : "text-ink font-medium"}`}
        >
          {title}
        </span>
        <span className="text-ink-2 mt-0.5 block max-w-[64ch] text-sm leading-snug">{detail}</span>
      </span>
    </label>
  );
}
