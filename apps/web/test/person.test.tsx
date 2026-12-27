/**
 * What a person could lose, or could not do.
 *
 * Each of these was found by using the site, and each failed before its fix.
 */

import {
  addEntrant,
  appendEvent,
  createTournament,
  parseConfig,
  replay,
  startStage,
  type DomainEvent,
  type EventEnvelope,
  type EventLog,
  type TournamentConfigInput,
} from "@bracketeer/engine";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { decode, encode } from "../src/lib/codec.js";
import { embedSnippet, shareLink } from "../src/lib/share.js";

const AT = 1_700_000_000_000;
const four = ["Ana", "Ben", "Cleo", "Dan"];

function build(config: TournamentConfigInput, names: string[], { name = "Club Open", started = true } = {}): EventLog {
  let log: EventLog = [];
  const add = (event: DomainEvent) => {
    log = appendEvent(log, "test", event, AT + log.length);
  };
  add(createTournament({ name, config, seed: 42, createdAt: new Date(AT).toISOString() }));
  names.forEach((entrant, i) => add(addEntrant({ id: `e${i}`, name: entrant, seed: i + 1 })));
  const first = replay(log).config.stages[0];
  if (started && first) for (const event of startStage(replay(log), first.id)) add(event);
  return log;
}

function store(id: string, log: EventLog) {
  localStorage.setItem(`bracketeer.log.${id}`, JSON.stringify(log));
}

function open(log: EventLog, tab = "") {
  store("demo", log);
  window.location.hash = tab ? `#/t/demo/${tab}` : "#/t/demo";
  return render(<App />);
}

const stored = (id = "demo") => JSON.parse(localStorage.getItem(`bracketeer.log.${id}`) ?? "[]") as EventEnvelope[];
const points = { score: { kind: "points" as const, target: 13 } };

async function record(user: ReturnType<typeof userEvent.setup>, first: string, second: string) {
  await user.click((await screen.findAllByRole("button", { name: /enter the score/i }))[0]!);
  const [a, b] = [...document.querySelectorAll<HTMLInputElement>("form input")];
  await user.type(a!, first);
  await user.type(b!, second);
  await user.click(screen.getByRole("button", { name: "Record" }));
}

afterEach(() => {
  window.location.hash = "#/";
});

describe("another tournament opened in the same tab", () => {
  it("is the one shown, and the one a score is saved to", async () => {
    const user = userEvent.setup();
    store("second", build(points, ["Xan", "Yui", "Zoe", "Wim"], { name: "Second" }));
    open(build(points, four, { name: "First" }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("First");

    act(() => {
      window.location.hash = "#/t/second";
      // A browser says this for a new hash, and happy-dom does not.
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Second"));

    await record(user, "13", "4");
    await waitFor(() => expect(stored("second").some((e) => e.event.type === "result_reported")).toBe(true));
    expect(replay(stored("second")).name).toBe("Second");
    expect(replay(stored("demo")).name).toBe("First");
  });
});

describe("undo", () => {
  it("takes back one renaming, not its last letter", async () => {
    const user = userEvent.setup();
    open(build(points, four, { started: false }), "entrants");

    await user.type(screen.getByDisplayValue("Ana"), " Maria");
    await user.tab();
    expect(screen.getByDisplayValue("Ana Maria")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByDisplayValue("Ana")).toBeInTheDocument();
  });

  it("takes back a whole start, not the last round of it", async () => {
    const user = userEvent.setup();
    open(build(points, four, { started: false }));

    await user.click(screen.getByRole("button", { name: /start the tournament/i }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("button", { name: /start the tournament/i })).toBeInTheDocument();
  });

  it("takes back the result whose correction is open", async () => {
    const user = userEvent.setup();
    open(build(points, four));
    await user.click(screen.getAllByRole("button", { name: /enter the score/i })[0]!);
    const [one, other] = screen.getAllByLabelText(/^Score for/) as [HTMLElement, HTMLElement];
    await user.type(one, "13");
    await user.type(other, "5{Enter}");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByText("1 played")).toBeNull();
    for (const field of screen.getAllByLabelText(/^Score for/)) expect(field).toHaveValue("");
  });

  it("does not take back the tournament itself", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/new";
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("button", { name: /start the tournament/i });
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("does not give the number of an undone score to the next one", async () => {
    // Somebody who already has the first keeps it, and never takes in the second.
    const user = userEvent.setup();
    open(build(points, four));
    await record(user, "13", "4");
    await waitFor(() => expect(stored().some((e) => e.event.type === "result_reported")).toBe(true));
    const theirs = stored();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await record(user, "2", "13");
    await waitFor(() => {
      const result = stored().find((e) => e.event.type === "result_reported");
      expect(result?.event).toMatchObject({ result: { scores: [2, 13] } });
    });

    const mine = stored().find((e) => e.event.type === "result_reported")!;
    expect(theirs.some((e) => e.id === mine.id)).toBe(false);
  });

  it("stays undone when an older link comes back", async () => {
    const user = userEvent.setup();
    const { unmount } = open(build(points, four));
    await record(user, "13", "4");
    await waitFor(() => expect(stored().some((e) => e.event.type === "result_reported")).toBe(true));
    const older = encode(stored());
    await user.click(screen.getByRole("button", { name: "Undo" }));
    unmount();

    window.location.hash = `#/t/demo?d=${older}`;
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText(/1 played/i)).not.toBeInTheDocument();
  });
});

describe("the rules, typed", () => {
  const type = async (label: RegExp | string, text: string) => {
    const user = userEvent.setup();
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, text);
    await user.tab();
    return screen.getByLabelText(label);
  };

  it("takes the number of sides as it is typed", async () => {
    open(build(points, four, { started: false }), "rules");
    expect(await type(/sides per fixture/i, "4")).toHaveValue("4");
    await waitFor(() => expect(replay(stored()).config.match.sidesPerMatch).toBe(4));
  });

  it("takes half a point for a draw, with a point or a comma", async () => {
    open(build(points, four, { started: false }), "rules");
    expect(await type("A draw", "0.25")).toHaveValue("0.25");
    expect(await type("A draw", "0,5")).toHaveValue("0.5");
  });

  it("can leave the points by place blank", async () => {
    open(build({ score: { kind: "placement", pointsByPlace: [10, 6] } }, four, { started: false }), "rules");
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText(/points by finishing place/i));
    await user.tab();
    await waitFor(() => expect(replay(stored()).config.score).toMatchObject({ pointsByPlace: [] }));
  });

  it("keeps the page when a number makes no sense", async () => {
    open(build(points, four, { started: false }), "rules");
    expect(await type(/played to/i, "0")).toHaveValue("13");
    expect(await type(/played to/i, "abc")).toHaveValue("13");
  });

  it("refuses a way of recording that contradicts what was already entered, and says so", async () => {
    const user = userEvent.setup();
    open(build(points, four));
    await record(user, "13", "4");
    await user.click(screen.getByRole("link", { name: "Rules" }));
    await user.selectOptions(screen.getByLabelText(/a result is recorded as/i), "sets");

    expect(await screen.findByRole("alert")).toHaveTextContent(/was not applied/i);
    expect(screen.getByLabelText(/a result is recorded as/i)).toHaveValue("points");
  });

  it("refuses it after a final too, where nobody waits for the winner", async () => {
    const user = userEvent.setup();
    open(build(points, ["Ana", "Ben"]));
    await record(user, "13", "4");
    await user.click(screen.getByRole("link", { name: "Rules" }));
    await user.selectOptions(screen.getByLabelText(/a result is recorded as/i), "sets");

    expect(await screen.findByRole("alert")).toHaveTextContent(/was not applied/i);
    expect(screen.getByLabelText(/a result is recorded as/i)).toHaveValue("points");
    await user.click(screen.getByRole("link", { name: "Fixtures" }));
    expect(screen.getByText(/1 played/i)).toBeInTheDocument();
  });

  it("says so when it is a score that another tab's new rules contradict", async () => {
    const user = userEvent.setup();
    const log = build(points, four);
    open(log);
    await screen.findAllByRole("button", { name: /enter the score/i });
    const rules = parseConfig({ score: { kind: "sets" } });
    store("demo", appendEvent(log, "test", { type: "config_replaced", config: rules }, AT + 99));
    await record(user, "13", "4");

    expect(await screen.findByRole("alert")).toHaveTextContent(/was not applied/i);
    expect(screen.queryByText(/1 played/i)).toBeNull();
    expect(replay(stored()).config.score.kind).toBe("sets");
  });

  it("applies the raw text without putting back what was changed above it", async () => {
    const user = userEvent.setup();
    open(build(points, four, { started: false }), "rules");
    await user.selectOptions(screen.getByLabelText("Tiebreaker 1"), "buchholz");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByLabelText("Tiebreaker 1")).toHaveValue("buchholz");
  });
});

describe("results on the sheet", () => {
  const rowOf = async () => {
    const heading = await screen.findByText("Results");
    return within(heading.closest("section") as HTMLElement).getAllByRole("listitem")[0] as HTMLElement;
  };

  it("puts each side's sets against its own name", async () => {
    const log = build({ score: { kind: "sets", bestOf: 3 } }, ["Ana", "Ben"]);
    const match = replay(log).matches[0]!;
    const result = { kind: "sets" as const, sets: [[11, 6], [11, 8]] };
    open(appendEvent(log, "test", { type: "result_reported", matchId: match.id, result }, AT + 50));

    const lines = [...(await rowOf()).querySelectorAll("div.flex.items-baseline")].map((l) => l.textContent);
    expect(lines).toEqual(["Ana11  11", "Ben6  8"]);
  });

  it("puts each time against its own name, and takes a decimal comma", async () => {
    const user = userEvent.setup();
    open(build({ score: { kind: "time" } }, ["Ana", "Ben"]));
    await record(user, "12,4", "11.9");
    const lines = [...(await rowOf()).querySelectorAll("div.flex.items-baseline")].map((l) => l.textContent);
    expect(lines).toEqual(["Ana12.4", "Ben11.9"]);
  });

  it("starts a correction from the score that was entered", async () => {
    const user = userEvent.setup();
    open(build(points, four));
    await record(user, "13", "4");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Score for Ana")).toHaveValue("13");
    expect(screen.getByLabelText("Score for Dan")).toHaveValue("4");
  });

  it("does not take a draw where somebody has to go through", async () => {
    // It used to, and the next opponent then went through without playing.
    const user = userEvent.setup();
    open(build({ score: { kind: "points", allowDraw: true } }, four));
    await record(user, "1", "1");
    expect(await screen.findByRole("alert")).toHaveTextContent(/has to go through/i);
  });
});

describe("a semi-final corrected after the final", () => {
  it("does not leave the final's score to somebody who did not play it", async () => {
    const user = userEvent.setup();
    open(build(points, four));
    for (let i = 0; i < 3; i += 1) await record(user, "13", "4");
    expect(await screen.findByText(/3 played/i)).toBeInTheDocument();

    // The last one listed is the first that was played.
    const edits = screen.getAllByRole("button", { name: "Edit" });
    await user.click(edits[edits.length - 1]!);
    expect(screen.getByText(/later fixtures have been played/i)).toBeInTheDocument();
    const [a, b] = [...document.querySelectorAll<HTMLInputElement>("form input")];
    await user.clear(a!);
    await user.type(a!, "2");
    await user.clear(b!);
    await user.type(b!, "13");
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(await screen.findByText(/2 played/i)).toBeInTheDocument();
    expect(screen.getByText(/1 awaiting a score/i)).toBeInTheDocument();

    // One press, so one Undo brings the final back too.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText(/3 played/i)).toBeInTheDocument();
  });
});

describe("the calendar, west of Greenwich", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
    if (zone === undefined) delete process.env.TZ;
  });

  it("lists fixtures under the day they are played, at noon as in the evening", async () => {
    process.env.TZ = "America/New_York";
    let log = build(points, four);
    const [first, second] = replay(log).matches;
    // Noon and 20:30 on Saturday 13 June in New York. The second is already
    // Sunday in UTC, and midnight UTC on the 13th is still Friday there.
    for (const [match, scheduledAt] of [[first!, "2026-06-13T16:00:00.000Z"], [second!, "2026-06-14T00:30:00.000Z"]] as const) {
      log = appendEvent(log, "test", { type: "match_scheduled", matchId: match.id, scheduledAt, venueId: null }, AT + 50);
    }
    open(log, "calendar");

    const day = (date: number) =>
      new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(new Date(2026, 5, date, 12));
    const heading = screen.getByRole("heading", { name: day(13) });
    expect(within(heading.closest("section") as HTMLElement).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("heading", { name: day(12) })).not.toBeInTheDocument();
  });
});

describe("a watch link", () => {
  it("does not offer to record a score, that day or the next", async () => {
    const log = build(points, four);
    window.location.hash = `#/t/seen?d=${encode(log)}`;
    const { unmount } = render(<App />);
    await screen.findByText(/you are watching/i);
    expect(screen.queryByRole("button", { name: /enter the score/i })).not.toBeInTheDocument();
    unmount();

    window.location.hash = "#/t/seen";
    render(<App />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: /enter the score/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Go live" })).not.toBeInTheDocument();
  });

  describe("after a score was taken back", () => {
    const before = build(points, four);
    const matchId = replay(before).matches[0]!.id;
    const scored = appendEvent(before, "test", { type: "result_reported", matchId, result: { kind: "points", scores: [13, 4] } }, AT + 50);
    const undone = scored.filter((e) => !before.includes(e)).map((e) => e.id);
    const link = (id: string, log: EventLog, gone: string[] = []) => {
      const { config } = replay(log);
      const { url } = shareLink({ id, log, config, audience: "watch", writeKey: "", live: false, undone: gone });
      return url.slice(url.indexOf("#"));
    };

    it("no longer shows it to somebody who had seen it", async () => {
      window.location.hash = link("returning", scored);
      const { unmount } = render(<App />);
      expect(await screen.findByText(/1 played/i)).toBeInTheDocument();
      unmount();

      window.location.hash = link("returning", before, undone);
      const again = render(<App />);
      await screen.findByRole("heading", { level: 1 });
      expect(screen.queryByText(/1 played/i)).not.toBeInTheDocument();
      await waitFor(() => expect(stored("returning").some((e) => e.event.type === "result_reported")).toBe(false));
      again.unmount();

      // The older link, still in the chat, does not bring it back.
      window.location.hash = link("returning", scored);
      render(<App />);
      await screen.findByRole("heading", { level: 1 });
      expect(screen.queryByText(/1 played/i)).not.toBeInTheDocument();
    });

    it("takes nothing away from the person who runs the tournament", async () => {
      // Anybody can write such a link.
      store("own", scored);
      localStorage.setItem("bracketeer.key.own", "organiserkey01");
      window.location.hash = link("own", before, undone);
      render(<App />);
      expect(await screen.findByText(/1 played/i)).toBeInTheDocument();
    });
  });

  it("can be turned into a tournament of one's own", async () => {
    const user = userEvent.setup();
    window.location.hash = `#/t/seen?d=${encode(build(points, four))}`;
    render(<App />);
    await user.click(await screen.findByRole("button", { name: /make my own copy/i }));
    expect((await screen.findAllByRole("button", { name: /enter the score/i })).length).toBe(2);
    expect(window.location.hash).not.toContain("seen");
  });

  it("gains the private fields when the organiser link follows", async () => {
    const config = { ...points, entrantFields: [{ key: "phone", label: "Phone" }] };
    let full = build(config, four, { started: false });
    full = appendEvent(full, "test", { type: "entrant_updated", id: "e0", patch: { meta: { phone: "0612345678" } } }, AT + 40);
    const watch = JSON.parse(JSON.stringify(full).replace('"phone":"0612345678"', "").replace('{"key":"phone","label":"Phone"}', "")) as EventLog;

    window.location.hash = `#/t/seen?d=${encode(watch)}`;
    const { unmount } = render(<App />);
    await screen.findByRole("heading", { level: 1 });
    unmount();

    window.location.hash = `#/t/seen/entrants?d=${encode(full)}&k=organiserkey01`;
    render(<App />);
    expect(await screen.findByDisplayValue("0612345678")).toBeInTheDocument();
  });
});

describe("something that is not a tournament", () => {
  const broken = { ...appendEvent([], "x", addEntrant({ id: "a", name: "A" }), AT)[0]! };

  it("gives a message instead of an empty page, from a link", async () => {
    const log = [{ ...broken, event: { type: "entrant_added", entrant: { id: "a" } } }] as unknown as EventLog;
    window.location.hash = `#/t/bad/entrants?d=${encode(log)}`;
    render(<App />);
    expect(await screen.findByText(/could not be read/i)).toBeInTheDocument();
  });

  it("is not opened or saved, from a file", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/";
    render(<App />);
    for (const log of [[], [{ ...broken, event: { type: "entrant_added", entrant: { id: "a" } } }]]) {
      const file = new File([JSON.stringify({ format: "bracketeer", version: 1, log })], "t.json", { type: "application/json" });
      await user.upload(screen.getByLabelText(/open a tournament file/i), file);
      expect(await screen.findByText(/damaged/i)).toBeInTheDocument();
    }
    expect(Object.keys(localStorage).filter((k) => k.startsWith("bracketeer.log."))).toEqual([]);
  });
});

describe("a name somebody else chose", () => {
  it("stays a name in the code pasted into a website", () => {
    const code = embedSnippet("https://x.test/#/embed/a?d=b", 'Club "A"><img src=x onerror=alert(1)>');
    const page = new DOMParser().parseFromString(code, "text/html");
    expect(page.querySelectorAll("img")).toHaveLength(0);
    expect(page.querySelector("iframe")?.getAttribute("title")).toBe('Club "A"><img src=x onerror=alert(1)>');
  });
});

describe("a private field that was removed", () => {
  it("does not go out with the watch link", async () => {
    const user = userEvent.setup();
    let log = build({ ...points, entrantFields: [{ key: "phone", label: "Phone" }] }, four, { started: false });
    log = appendEvent(log, "test", { type: "entrant_updated", id: "e0", patch: { meta: { phone: "0612345678" } } }, AT + 40);
    open(log, "entrants");
    const row = screen.getByRole("checkbox", { name: /share/i }).closest("li") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("link", { name: "Share" }));

    const link = (await screen.findByLabelText(/watch link/i)) as HTMLInputElement;
    const carried = JSON.stringify(decode(/[?&]d=([^&]+)/.exec(link.value)?.[1] ?? ""));
    expect(carried).not.toContain("0612345678");
  });
});

describe("a tournament too large for a link", () => {
  it("can still be taken away as a file, by whoever runs it or watches it", async () => {
    // Names nothing can compress, so that a few of them are enough.
    let n = 1;
    const letter = () => ((n = (n * 48_271) % 2_147_483_647) % 36).toString(36);
    const names = Array.from({ length: 300 }, () => Array.from({ length: 160 }, letter).join(""));
    const user = userEvent.setup();
    const files = vi.mocked(URL.createObjectURL);
    files.mockClear();
    open(build(points, names, { started: false }), "share");

    expect(await screen.findByText(/too large to put in a link/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /download as a file/i }));
    expect(files).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText("Someone helping run it"));
    await user.click(screen.getByRole("button", { name: /download as a file/i }));
    expect(files).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: /print the sheet/i })).toBeInTheDocument();
  });
});

describe("removing a tournament", () => {
  it("can be taken back, since this may be the only copy", async () => {
    const user = userEvent.setup();
    store("demo", build(points, four));
    localStorage.setItem("bracketeer.index", JSON.stringify([{ id: "demo", name: "Club Open", updatedAt: AT, entrants: 4 }]));
    window.location.hash = "#/";
    render(<App />);
    await user.click(screen.getByRole("button", { name: /remove club open/i }));
    await user.click(await screen.findByRole("button", { name: /put it back/i }));
    expect(await screen.findByRole("link", { name: "Club Open" })).toBeInTheDocument();
    await waitFor(() => expect(replay(stored()).entrants).toHaveLength(4));
  });
});

describe("a ladder", () => {
  it("takes a challenge, and moves the winner up", async () => {
    const user = userEvent.setup();
    open(build({ ...points, stages: [{ kind: "ladder", id: "main", challengeRange: 3 }] }, four));

    await user.selectOptions(screen.getByLabelText("Challenger"), "4. Dan");
    await user.selectOptions(screen.getByLabelText("Challenged"), "2. Ben");
    await user.click(screen.getByRole("button", { name: /add the challenge/i }));
    await record(user, "5", "13");
    await user.click(screen.getByRole("link", { name: "Standings" }));

    const ladder = (await screen.findByText("The ladder")).closest("section") as HTMLElement;
    expect(within(ladder).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1Ana", "2Dan", "3Ben", "4Cleo"]);
  });
});

describe("rotating partners", () => {
  it("shows who plays with whom, and scores the pair once", async () => {
    const user = userEvent.setup();
    const eight = [...four, "Eva", "Flo", "Gus", "Hal"];
    open(build({ ...points, entrant: { kind: "drawn_team", teamSize: 2 }, stages: [{ kind: "swiss", id: "main", rounds: 2 }] }, eight));

    const waiting = await screen.findAllByRole("button", { name: /enter the score/i });
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toHaveTextContent(/^\w+ & \w+v\w+ & \w+/);

    await record(user, "13", "4");
    expect(await screen.findByText(/1 played/i)).toBeInTheDocument();
    await record(user, "13", "4");
    await user.click(await screen.findByRole("button", { name: /draw the next round/i }));
    expect(await screen.findAllByRole("button", { name: /enter the score/i })).toHaveLength(2);
    await user.click(screen.getByRole("link", { name: "Standings" }));
    expect(await screen.findAllByRole("row")).toHaveLength(9);
  });
});

describe("the score sheet over the draw", () => {
  it("holds the focus, and gives it back to the fixture", async () => {
    const user = userEvent.setup();
    open(build(points, four), "draw");
    const fixture = (await screen.findAllByRole("button", { name: /versus/i }))[0]!;
    await user.click(fixture);
    const dialog = await screen.findByRole("dialog");
    for (let i = 0; i < 8; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(fixture);
  });
});

describe("a browser that stores nothing", () => {
  it("still opens the tournament that was just typed in", async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    window.location.hash = "#/new";
    render(<App />);
    fireEvent.change(screen.getByPlaceholderText(/Marie Dubois/), { target: { value: four.join("\n") } });
    await user.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText(/4 entrants/)).toBeInTheDocument();
    expect(await screen.findByText(/refusing to save/i)).toBeInTheDocument();
    setItem.mockRestore();
  });
});

const leave = vi.fn(async () => undefined);
vi.mock("trystero/nostr", () => ({
  joinRoom: () => ({
    makeAction: () => ({ send: async () => undefined, onMessage: null }),
    getPeers: () => ({}),
    leave,
  }),
}));

describe("live sync", () => {
  it("stays off when it was turned off while it was connecting", async () => {
    open(build(points, four));
    fireEvent.click(await screen.findByRole("button", { name: "Go live" }));
    fireEvent.click(screen.getByRole("button", { name: "…" }));
    await waitFor(() => expect(leave).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Go live" })).toBeInTheDocument();
  });
});
