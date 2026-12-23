/**
 * The service worker, run as the browser runs it, against a cache and a network
 * held in memory. What matters is what a person sees in a hall with no signal.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCOPE = "https://bracketeer.maxgfr.fr/";
const code = readFileSync(join(import.meta.dirname, "../public/sw.js"), "utf8");

type Handler = (event: unknown) => void;

function pageOf(version: string): string {
  return `<script type="module" src="/assets/index-${version}.js"></script><link rel="icon" href="./icon.svg">`;
}

function browser() {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (request: RequestInfo | URL) =>
    new URL(typeof request === "string" ? request : "url" in request ? request.url : request.href, SCOPE).href;

  const network = { files: new Map<string, string>(), down: false, hangs: false };
  const fetcher = vi.fn(async (request: RequestInfo | URL) => {
    if (network.hangs) return new Promise<Response>(() => {});
    if (network.down) throw new TypeError("Failed to fetch");
    const body = network.files.get(keyOf(request));
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
  });

  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name) as Map<string, Response>;
    const cache = {
      match: async (request: RequestInfo | URL) => store.get(keyOf(request))?.clone(),
      put: async (request: RequestInfo | URL, response: Response) => void store.set(keyOf(request), response),
      delete: async (request: RequestInfo | URL) => store.delete(keyOf(request)),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      addAll: async (requests: string[]) => {
        for (const request of requests) store.set(keyOf(request), await fetcher(request));
      },
    };
    return cache;
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };

  const handlers = new Map<string, Handler>();
  const self = {
    location: new URL(`${SCOPE}sw.js`),
    registration: { scope: SCOPE },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  new Function("self", "caches", "fetch", code)(self, caches, fetcher);

  const fire = async (type: string, request?: { url: string; mode: string }) => {
    const waiting: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    handlers.get(type)?.({
      request: request && { method: "GET", ...request },
      waitUntil: (p: Promise<unknown>) => waiting.push(p),
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
    });
    const response = await answer;
    const text = response ? await response.text().catch(() => "") : undefined;
    if (!network.hangs) await Promise.all(waiting);
    return { text, handled: answer !== undefined };
  };

  return {
    network,
    stores,
    publish: (version: string) => {
      network.files.set(SCOPE, pageOf(version));
      network.files.set(`${SCOPE}index.html`, pageOf(version));
      for (const url of [...network.files.keys()]) if (url.includes("/assets/")) network.files.delete(url);
      network.files.set(`${SCOPE}assets/index-${version}.js`, `code ${version}`);
      network.files.set(`${SCOPE}icon.svg`, "<svg/>");
    },
    install: async () => {
      await fire("install");
      await fire("activate");
    },
    visit: () => fire("fetch", { url: SCOPE, mode: "navigate" }),
    navigate: (path: string) => fire("fetch", { url: new URL(path, SCOPE).href, mode: "navigate" }),
    load: (path: string) => fire("fetch", { url: new URL(path, SCOPE).href, mode: "cors" }),
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout"] }));
afterEach(() => vi.useRealTimers());

describe("in a hall with no signal", () => {
  it("opens after a single visit", async () => {
    const b = browser();
    b.publish("one");
    // The first page loads without the worker, which is installed afterwards.
    await b.install();

    b.network.down = true;
    expect((await b.visit()).text).toBe(pageOf("one"));
    expect((await b.load("assets/index-one.js")).text).toBe("code one");
  });

  it("does not wait for a network that never answers", async () => {
    const b = browser();
    b.publish("one");
    await b.install();
    await b.visit();
    await b.load("assets/index-one.js");

    b.network.hangs = true;
    const visit = b.visit();
    await vi.advanceTimersByTimeAsync(5000);
    const shown = await Promise.race([visit, new Promise((r) => process.nextTick(() => setImmediate(() => r("waiting"))))]);
    expect(shown).toMatchObject({ text: pageOf("one") });
  });
});

describe("an update", () => {
  it("never leaves a new page with the files of the old one", async () => {
    const b = browser();
    b.publish("one");
    await b.install();
    await b.visit();
    await b.load("assets/index-one.js");

    // The new page arrives and its script does not.
    b.publish("two");
    b.network.files.delete(`${SCOPE}assets/index-two.js`);
    expect((await b.visit()).text).toBe(pageOf("one"));

    b.network.down = true;
    expect((await b.visit()).text).toBe(pageOf("one"));
    expect((await b.load("assets/index-one.js")).text).toBe("code one");
  });

  it("is used as soon as it is complete, and the old files are let go", async () => {
    const b = browser();
    b.publish("one");
    await b.install();
    await b.visit();
    await b.load("assets/index-one.js");

    b.publish("two");
    expect((await b.visit()).text).toBe(pageOf("two"));
    const kept = [...b.stores.values()].flatMap((store) => [...store.keys()]);
    expect(kept).toContain(`${SCOPE}assets/index-two.js`);
    expect(kept).not.toContain(`${SCOPE}assets/index-one.js`);
  });
});

describe("an update cut short", () => {
  it("does not cost the copy an earlier version of the worker kept", async () => {
    const b = browser();
    // What the first version of the worker had stored.
    b.stores.set(
      "bracketeer-v1",
      new Map([
        [SCOPE, new Response(pageOf("one"))],
        [`${SCOPE}index.html`, new Response(pageOf("one"))],
        [`${SCOPE}assets/index-one.js`, new Response("code one")],
      ]),
    );
    b.publish("two");
    b.network.files.delete(`${SCOPE}assets/index-two.js`);
    await b.install();

    b.network.down = true;
    expect((await b.visit()).text).toBe(pageOf("one"));
    expect((await b.load("assets/index-one.js")).text).toBe("code one");

    // Once the update is complete, the old copy goes.
    b.network.down = false;
    b.publish("two");
    expect((await b.visit()).text).toBe(pageOf("two"));
    expect([...b.stores.keys()]).toEqual(["bracketeer-v2"]);
  });
});

describe("what is not this app's", () => {
  it("leaves the caches and the pages of the other sites alone", async () => {
    const b = browser();
    b.stores.set("cursus-v3", new Map([["https://maxgfr.github.io/cursus/", new Response("cursus")]]));
    b.stores.set("bracketeer-v1", new Map());
    b.publish("one");
    await b.install();
    await b.visit();

    expect([...b.stores.keys()].sort()).toEqual(["bracketeer-v2", "cursus-v3"]);
    const other = await b.load("https://maxgfr.github.io/cursus/app.js");
    expect(other.handled).toBe(false);
  });

  it("does not take the page that brings the data over for the app", async () => {
    const b = browser();
    b.publish("one");
    await b.install();
    expect((await b.navigate("move.html")).handled).toBe(false);
    expect((await b.navigate("move.html?a=b")).handled).toBe(false);
    expect((await b.navigate("unknown")).handled).toBe(true);
  });

  it("leaves what search engines read to the network, and keeps none of it", async () => {
    const b = browser();
    b.publish("one");
    const home = `${pageOf("one")}<link rel="canonical" href="${SCOPE}"><a href="./about/">About</a>`;
    b.network.files.set(SCOPE, home);
    await b.install();
    for (const path of ["about", "about/", "about/fr/", "robots.txt", "sitemap.xml", "og.png"]) {
      expect((await b.navigate(path)).handled).toBe(false);
    }
    expect([...(b.stores.get("bracketeer-v2")?.keys() ?? [])].sort()).toEqual([
      `${SCOPE}assets/index-one.js`,
      `${SCOPE}icon.svg`,
      `${SCOPE}index.html`,
    ]);

    b.network.down = true;
    expect((await b.visit()).text).toBe(home);
  });
});
