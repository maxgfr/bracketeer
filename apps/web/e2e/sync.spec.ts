/**
 * The tournaments on a storage of the user's own (localkeep, on a GitHub repository in memory). What must hold:
 * nothing is lost, nothing is asked of the network nor loaded while it is off, and nothing readable leaves the device.
 */

import { replay, type EventEnvelope } from "@bracketeer/engine";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  connectGithub,
  copySetupCode,
  enterSetupCode,
  eraseBrowserData,
  expectConnected,
  fakeGithub,
  panel,
  requestsOutside,
  serveGithub,
  syncNow,
  type FakeGithub,
} from "./fake-github.js";

const phoneSize = { width: 390, height: 844 };
// A service worker hides the requests from the fake.
test.use({ serviceWorkers: "block", viewport: phoneSize });

const FILE = "localkeep/bracketeer.lk";

interface Stored {
  logs: Record<string, EventEnvelope[]>;
  meta: Record<string, unknown>;
}
/** What the version before this one stored, written by its own build: two tournaments, and one that is watched. */
const { local, ...BEFORE } = JSON.parse(
  readFileSync(new URL("fixtures/storage-before-sync.json", import.meta.url), "utf8"),
) as Stored & { local: Record<string, string> };
const [LEAGUE, NIGHT, FINAL] = ["8y67hdjvcq", "fhgd3a6s9m", "omsyatxb6a"] as const;

/** Everything in the app's own database, as it is stored. */
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ logs: Record<string, never>; meta: Record<string, unknown> }>((resolve, reject) => {
        const request = indexedDB.open("bracketeer", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const out: Record<string, Record<string, never>> = {};
          const tx = request.result.transaction(["logs", "meta"]);
          for (const name of ["logs", "meta"]) {
            const keys = tx.objectStore(name).getAllKeys();
            const values = tx.objectStore(name).getAll();
            values.onsuccess = () => {
              out[name] = Object.fromEntries(keys.result.map((key, i) => [String(key), values.result[i] as never]));
            };
          }
          tx.oncomplete = () => {
            request.result.close();
            resolve(out as never);
          };
        };
      }),
  ) as Promise<Stored>;

/** Writes in the app's database, from a page of the origin that is not the app. */
async function write(page: Page, { logs = {}, meta = {} }: Partial<Stored>) {
  await page.goto("/robots.txt");
  await page.evaluate(
    (given) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bracketeer", 1);
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => {
          for (const name of ["logs", "meta"]) request.result.createObjectStore(name);
        };
        request.onsuccess = () => {
          const tx = request.result.transaction(["logs", "meta"], "readwrite");
          for (const [name, entries] of Object.entries(given)) {
            for (const [key, value] of Object.entries(entries)) tx.objectStore(name).put(value, key);
          }
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
        };
      }),
    { logs, meta },
  );
}

async function openBefore(page: Page) {
  await write(page, BEFORE);
  await page.evaluate((entries) => Object.assign(localStorage, entries), local);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Club night" })).toBeVisible();
}

const state = async (page: Page, id: string) => replay((await stored(page)).logs[id] ?? []);
const played = async (page: Page, id: string) => (await state(page, id)).matches.filter((m) => m.result).length;
const names = async (page: Page, id: string) => (await state(page, id)).entrants.map((e) => e.name).sort();

async function openPanel(page: Page) {
  if (!/#\/$|\/$/.test(page.url())) await page.getByRole("link", { name: "Bracketeer", exact: true }).click();
  const open = page.getByRole("button", { name: "Set up your storage" });
  await expect(open.or(panel(page))).toBeVisible();
  if (await open.isVisible()) await open.click();
  await expect(panel(page)).toBeVisible();
}
async function sync(page: Page) {
  await openPanel(page);
  await syncNow(page);
  await expect(panel(page).getByRole("alert")).toBeEmpty();
}
async function connect(page: Page) {
  await openPanel(page);
  await connectGithub(page);
  await expectConnected(page);
}

let github: FakeGithub;
test.beforeEach(async ({ context }) => {
  github = fakeGithub();
  await serveGithub(context, github);
});

async function device(browser: Browser): Promise<Page> {
  const context: BrowserContext = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    serviceWorkers: "block",
    viewport: phoneSize,
  });
  await serveGithub(context, github);
  const page = await context.newPage();
  await page.goto("/");
  return page;
}
/** Another device, with what `page` has. */
async function secondDevice(browser: Browser, page: Page) {
  const phone = await device(browser);
  await openPanel(phone);
  await openPanel(page);
  await enterSetupCode(phone, await copySetupCode(page));
  await expectConnected(phone);
  return phone;
}

const tournament = async (page: Page, name: string, tab = "Fixtures") => {
  await page.getByRole("link", { name: "Bracketeer", exact: true }).click();
  await page.getByRole("link", { name, exact: true }).click();
  await page.getByRole("navigation").getByRole("link", { name: tab, exact: true }).click();
};
async function addEntrant(page: Page, name: string) {
  await page.getByLabel(/^Names/).fill(name);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(`input[value="${name}"]`)).toBeVisible();
}
async function score(page: Page, a: string, b: string) {
  await page.getByRole("button", { name: /enter the score/i }).first().click();
  const fields = page.locator("form input");
  await fields.nth(0).fill(a);
  await fields.nth(1).fill(b);
  await page.getByRole("button", { name: "Record" }).click();
}

test("off, nothing is asked of the network nor loaded, and what the version before stored does not change", async ({
  page,
  context,
  baseURL,
}) => {
  const outside = requestsOutside(context, baseURL!);
  const loaded: string[] = [];
  context.on("request", (request) => loaded.push(new URL(request.url()).pathname));
  await openBefore(page);
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(3);
  // Started, one played, one undone before: as it was left.
  await tournament(page, "Club night", "Entrants");
  await expect(page.getByLabel("Phone for Marie")).toHaveValue("0612345678");
  await page.goto("/#/t/" + FINAL);
  await expect(page.getByText("You are watching")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("listitem")).toHaveCount(3);

  const after = await stored(page);
  expect(after.logs).toEqual(BEFORE.logs);
  // The list says when each was last opened: nothing else of it changed.
  const undated = (index: unknown) =>
    (index as { id: string }[]).map((t) => ({ ...t, updatedAt: 0 })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const key = "bracketeer.index";
  expect({ ...after.meta, [key]: undated(after.meta[key]) }).toEqual({ ...BEFORE.meta, [key]: undated(BEFORE.meta[key]) });
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual(local);
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual(["bracketeer"]);
  const scripts = loaded.filter((path) => path.endsWith(".js"));
  expect(new Set(scripts).size).toBe(1);

  await page.getByRole("button", { name: "Set up your storage" }).click();
  await expect(panel(page).getByText(/^Off\./)).toBeVisible();
  await tournament(page, "Spring league", "Entrants");
  await addEntrant(page, "Oscar");
  await page.waitForTimeout(500);
  expect(outside).toEqual([]);
});

test("off, the service worker keeps nothing of the sync", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, serviceWorkers: "allow" });
  const outside = requestsOutside(context, baseURL!);
  const page = await context.newPage();
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const kept = () =>
    page.evaluate(async () => (await (await caches.open("bracketeer-v2")).keys()).map(({ url }) => new URL(url).pathname));
  await expect.poll(kept).toContain("/index.html");
  expect((await kept()).filter((path) => path.endsWith(".js"))).toHaveLength(1);
  expect(outside).toEqual([]);
  await context.close();
});

test("erased with the browser's data, everything comes back with the setup code, and goes on by itself", async ({ page, context }) => {
  await context.clock.install();
  await openBefore(page);
  await connect(page);
  const code = await copySetupCode(page);
  // Connecting changed nothing here, and nothing can be read there.
  expect(await stored(page)).toEqual(BEFORE);
  expect(github.files.get(FILE)!.bytes.toString("latin1")).not.toMatch(/Club night|Marie|0612345678/);

  await page.goto("/robots.txt");
  await eraseBrowserData(page);
  await page.goto("/");
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  await openPanel(page);
  await enterSetupCode(page, code);
  await expectConnected(page);
  await expect(page.getByRole("link", { name: "Club night" })).toBeVisible();
  const back = await stored(page);
  expect(back.logs).toEqual(BEFORE.logs);
  expect(back.meta[`bracketeer.undone.${NIGHT}`]).toEqual(BEFORE.meta[`bracketeer.undone.${NIGHT}`]);
  // The watched one still is, and the others are run here.
  await page.goto(`/#/t/${FINAL}`);
  await expect(page.getByText("You are watching")).toBeVisible();
  await page.goto(`/#/t/${NIGHT}`);
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();

  // After a reload, on the page of a tournament: the front page and its panel are never opened.
  await page.reload();
  const { sha } = github.files.get(FILE)!;
  await score(page, "13", "2");
  await expect.poll(() => played(page, NIGHT)).toBe(2);
  await page.clock.fastForward("02:00");
  await expect.poll(() => github.files.get(FILE)!.sha).not.toBe(sha);
});

test("two devices that run the same tournament keep every score, and what one undid stays undone", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);

  // The last fixture of the round here; a late entrant, and the first score undone, there.
  await tournament(page, "Club night");
  await score(page, "13", "5");
  await tournament(phone, "Spring league", "Entrants");
  await addEntrant(phone, "Oscar");
  await tournament(page, "Spring league", "Entrants");
  await addEntrant(page, "Rosa");
  for (const one of [page, phone, page]) await sync(one);
  for (const one of [page, phone]) {
    expect(await names(one, LEAGUE)).toEqual(["Emma", "Lucas", "Nina", "Oscar", "Rosa"]);
    expect(await played(one, NIGHT)).toBe(2);
  }

  await tournament(page, "Club night");
  await page.getByRole("button", { name: "Undo" }).click();
  await tournament(phone, "Club night", "Entrants");
  await phone.getByLabel("Name of entrant 2").fill("Lucie");
  await phone.keyboard.press("Enter");
  for (const one of [page, phone, page, phone]) await sync(one);
  for (const one of [page, phone]) {
    expect(await played(one, NIGHT)).toBe(1);
    expect(await names(one, NIGHT)).toContain("Lucie");
  }
  await phone.context().close();
});

test("new rules here and a score by the old ones there: one shows, the other can be put back", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await tournament(page, "Club night", "Rules");
  await page.getByRole("button", { name: "Undo" }).click();
  await sync(page);
  await sync(phone);

  const raw = async (one: Page, change: (config: Record<string, unknown>) => unknown) => {
    const field = one.getByLabel("Raw tournament configuration");
    await field.fill(JSON.stringify(change(JSON.parse(await field.inputValue()) as Record<string, unknown>)));
    await one.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(one.getByText("Applied.")).toBeVisible();
  };
  await tournament(page, "Club night", "Rules");
  await raw(page, (config) => ({ ...config, score: { kind: "sets" } }));
  await tournament(phone, "Club night");
  await score(phone, "13", "5");
  for (const one of [page, phone, page]) await sync(one);
  // The most recent, on both.
  for (const one of [page, phone]) {
    expect((await state(one, NIGHT)).config.score.kind).toBe("points");
    expect(await played(one, NIGHT)).toBe(1);
  }
  await openPanel(page);
  await panel(page).getByRole("button", { name: /^Put back Club night/ }).first().click();
  await expect(panel(page).getByRole("status")).toContainText("Put back");
  await expect.poll(async () => (await state(page, NIGHT)).config.score.kind).toBe("sets");
  for (const one of [page, phone]) await sync(one);
  expect((await state(phone, NIGHT)).config.score.kind).toBe("sets");
  await phone.context().close();
});

test("a tournament removed on one device goes from the others, and the page that shows it says so", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  // Another tab of the phone syncs while the tournament is on this one.
  const other = await phone.context().newPage();
  await other.goto("/");
  await tournament(phone, "Spring league", "Entrants");
  await phone.getByLabel(/^Names/).fill("Osc");

  await openPanel(page);
  await page.getByRole("button", { name: "Remove Spring league from all your devices" }).click();
  await expect(page.getByText("Spring league was removed from this device.")).toBeVisible();
  await sync(page);
  await sync(other);
  await expect(phone.getByText(/^This tournament was removed/)).toBeVisible();
  await expect(phone.getByLabel(/^Names/)).toHaveValue("Osc");
  expect((await stored(phone)).logs).not.toHaveProperty(LEAGUE);

  await phone.getByLabel(/^Names/).fill("Oscar");
  await phone.getByRole("button", { name: "Add", exact: true }).click();
  await expect(phone.getByText(/^This tournament was removed/)).toBeHidden();
  await sync(other);
  await sync(page);
  expect(await names(page, LEAGUE)).toContain("Oscar");
  await phone.context().close();
});

test("a device that has the watch link of a tournament gets the whole of it, and takes nothing away", async ({ page, browser }) => {
  await openBefore(page);
  await tournament(page, "Club night", "Share");
  const link = await page.getByLabel("Watch link").inputValue();
  await connect(page);

  const phone = await device(browser);
  await phone.goto(link);
  await expect(phone.getByText("You are watching")).toBeVisible();
  await phone.goto("/");
  await openPanel(phone);
  await enterSetupCode(phone, await copySetupCode(page));
  await expectConnected(phone);
  await sync(page);
  for (const one of [page, phone]) {
    const marie = (await state(one, NIGHT)).entrants.find((e) => e.name === "Marie");
    expect(marie?.meta.phone).toBe("0612345678");
    await tournament(one, "Club night");
    await expect(one.getByRole("button", { name: /enter the score/i })).toBeVisible();
  }

  // Removed there, then opened again from the link: a smaller copy never replaces the one that is run here.
  await openPanel(phone);
  await panel(phone).getByText("Sync automatically").click();
  await phone.getByRole("button", { name: /^Remove Club night/ }).click();
  await phone.goto(link);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Club night");
  await phone.goto("/");
  for (const one of [phone, page, phone]) await sync(one);
  for (const one of [page, phone]) {
    expect((await state(one, NIGHT)).entrants.find((e) => e.name === "Marie")?.meta.phone).toBe("0612345678");
  }
  await phone.context().close();
});

test("a backup file is added to what is here, and takes no score away", async ({ page, browser }) => {
  await openBefore(page);
  await openPanel(page);
  const download = page.waitForEvent("download");
  await panel(page).getByRole("button", { name: "Export to a file" }).click();
  const path = await (await download).path();

  const phone = await device(browser);
  await write(phone, BEFORE);
  await phone.goto("/");
  await tournament(phone, "Club night");
  await score(phone, "13", "5");
  await tournament(phone, "Club night", "Entrants");
  await openPanel(phone);
  await phone.getByRole("button", { name: /^Remove Spring league/ }).click();
  await panel(phone).getByLabel("File to import").setInputFiles(path);
  await panel(phone).getByRole("button", { name: "Import the file" }).click();
  await expect(phone.getByRole("link", { name: "Spring league" })).toBeVisible();
  expect(await played(phone, NIGHT)).toBe(2);
  await phone.context().close();
});

test("a tournament that is damaged here never replaces nor deletes the good copy", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  const log = structuredClone(BEFORE.logs[NIGHT]!);
  log[0]!.event = { type: "tournament_created" } as never;
  await write(phone, { logs: { [NIGHT]: log } });
  await phone.goto("/");
  await sync(phone);
  await expect(phone.getByText(/^One tournament of this device cannot be read/)).toBeVisible();
  await sync(page);
  expect((await stored(page)).logs).toEqual(BEFORE.logs);
  expect((await stored(phone)).logs[NIGHT]).toEqual(log);
  await phone.context().close();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the panel fits a phone, in the colours of the sheet (${colorScheme})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme });
    await openBefore(page);
    await openPanel(page);
    await expect(panel(page).getByLabel("Private repository")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phoneSize.width);
    await page.screenshot({ path: info.outputPath(`panel-${colorScheme}.png`), fullPage: true });
    // The switch of the masthead goes first, and what was typed stays.
    await panel(page).getByLabel("Private repository").fill("me/data");
    await page.getByTitle(/^Appearance/).click();
    await expect(panel(page)).toHaveAttribute("theme", "light");
    await expect(panel(page).getByLabel("Private repository")).toHaveValue("me/data");
  });
}
