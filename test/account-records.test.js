// Saved jobs, saved filters and opened history on a shared computer (web/src/lib/auth.js
// and owner.js): an account's records leave the browser with it, and only what was made
// while signed out joins the next account. Runs the page's own modules against a fake
// account server that merges as aws/lambda/account-store.cjs does.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");

const LIB = pathToFileURL(path.join(__dirname, "..", "web", "src", "lib") + path.sep).href;

// ?page=N on a module carries over to what it imports, so each page load gets its own
// copy of every store, as in a browser.
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    const page = /\?page=\d+$/.exec(context.parentURL || "");
    return page && r.url.startsWith(LIB) && !r.url.includes("?") ? { ...r, url: r.url + page[0] } : r;
  },
});

const job = (id) => ({ job_id: id, title: "Engineer " + id, company: "Example" });
const { setTimeout: later } = globalThis;
const wait = (ms) => new Promise((resolve) => later(resolve, ms));

// A page's timers end with it: opening the next page clears them.
let timers = [];
function closePage() {
  timers.forEach(clearTimeout);
  timers = [];
}
globalThis.setTimeout = (...args) => { const t = later(...args); timers.push(t); return t; };
test.after(() => { closePage(); globalThis.setTimeout = later; });

function browser() {
  const data = {};
  const accounts = {}; // id -> { seen, filters, saved }
  const calls = [];
  const held = {}; // route -> { answered, until }
  const failing = new Set();
  let refused = () => {};
  let session = null, pages = 0, down = false, quota = Infinity;
  const of = (id) => (accounts[id] ||= { seen: {}, filters: null, saved: null });
  const union = (stored, local) => (local && local.length
    ? [...(stored || []), ...local.filter((x) => !(stored || []).some((s) => s.id === x.id))] : stored);

  globalThis.localStorage = {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      if (Object.values({ ...data, [k]: String(v) }).join("").length > quota) throw new Error("Storage is full");
      data[k] = String(v);
    },
    removeItem: (k) => { delete data[k]; },
  };
  globalThis.fetch = async (url, init = {}) => {
    const hold = held[String(url).replace(/^api/, "")];
    if (!hold) return serve(url, init);
    const answer = hold.answered ? await serve(url, init) : null;
    await Promise.race([hold.until, new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal.reason)))]);
    return answer || serve(url, init);
  };
  const serve = async (url, init) => {
    const route = String(url).replace(/^api/, "");
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ route, body, session });
    const answer = (value, status = 200) => new Response(JSON.stringify(value), { status });
    if (down || failing.has(route)) return answer({ error: "Unavailable" }, 503);
    if (route === "/auth/config") return answer({ clientId: "client" });
    if (route === "/auth/me") return answer({ account: session && { id: session, name: session } });
    if (route === "/auth/logout") { session = null; return answer({ ok: true }); }
    if (route === "/auth/google") {
      session = body.credential;
      const a = of(session);
      a.seen = { ...body.seen, ...a.seen };
      a.filters = union(a.filters, body.filters);
      a.saved = union(a.saved, body.saved);
      return answer({ account: { id: session, name: session }, sync: a });
    }
    if (!session) { refused(); return answer({ error: "Sign in first." }, 401); }
    const a = of(session);
    if (route === "/sync") return answer(a);
    if (route === "/sync/seen") Object.assign(a.seen, body.seen);
    if (route === "/sync/saved") a.saved = body.items;
    if (route === "/sync/filters") a.filters = body.items;
    return answer({ ok: true });
  };

  return {
    data, of, calls,
    setDown: (v) => { down = v; },
    fail: (route, on) => { if (on) failing.add(route); else failing.delete(route); },
    fillStorage: () => { quota = Object.values(data).join("").length; },
    // Keeps a route waiting, before the server sees the request or after it answered.
    hold(route, { answered = false } = {}) {
      let release;
      held[route] = { answered, until: new Promise((resolve) => { release = resolve; }) };
      return () => { delete held[route]; release(); };
    },
    onceRefused: (fn) => { refused = () => { refused = () => {}; fn(); }; },
    endSession: () => { session = null; },
    switchSession: (id) => { session = id; },
    async open({ wait: ready = true } = {}) {
      closePage();
      const events = new EventTarget();
      let credential = null, reloads = 0;
      globalThis.window = globalThis;
      globalThis.location = { pathname: "/", search: "", reload: () => { reloads++; } };
      globalThis.addEventListener = events.addEventListener.bind(events);
      globalThis.dispatchEvent = events.dispatchEvent.bind(events);
      globalThis.google = { accounts: { id: {
        initialize: (o) => { credential = o.callback; }, renderButton() {}, disableAutoSelect() {},
      } } };
      globalThis.document = {
        documentElement: { dataset: {} },
        createElement: () => ({}),
        head: { appendChild: (s) => s.onload() },
      };
      const q = "?page=" + process.pid + ++pages + Math.floor(performance.now() * 1000);
      const auth = await import(LIB + "auth.js" + q);
      const { saved, savedItems } = await import(LIB + "saved.js" + q);
      const { presets } = await import(LIB + "presets.js" + q);
      const { seenStore } = await import(LIB + "seen.js" + q);
      const started = auth.start();
      if (ready) { await started; await auth.renderGoogleButton({ isConnected: true }); }
      return {
        auth, presets, seenStore,
        reloads: () => reloads,
        fire: (type, detail) => events.dispatchEvent(Object.assign(new Event(type), detail)),
        signIn: (id) => credential({ credential: id }) ?? wait(5),
        use(id) { saved.toggle(job(id)); presets.save("Filter " + id, { selected: {}, query: id }); seenStore.mark(id); },
        records: () => ({
          saved: savedItems().map((s) => s.id).sort(),
          filters: presets.all().map((p) => p.filters.query).sort(),
          seen: Object.keys(seenStore.all()).sort(),
        }),
      };
    },
  };
}

const all = (...ids) => ({ saved: ids, filters: ids, seen: ids });
const onServer = (a) => ({
  saved: (a.saved || []).map((s) => s.id).sort(),
  filters: (a.filters || []).map((p) => p.filters.query).sort(),
  seen: Object.keys(a.seen).sort(),
});

test("after A signs out, B signs in with none of A's records", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  page.use("jobA1"); // not hex: the random visitor id, which stays, must never contain it
  await page.auth.signOut();
  assert.deepEqual(page.records(), all(), "cleared from the page");
  assert.ok(!JSON.stringify(b.data).includes("jobA1"), "and from storage");
  assert.deepEqual(onServer(b.of("A")), all("jobA1"), "A's last changes reached A's account first");

  await page.signIn("B");
  assert.deepEqual(page.records(), all());
  assert.deepEqual(onServer(b.of("B")), all());

  await page.auth.signOut();
  await page.signIn("A");
  assert.deepEqual(page.records(), all("jobA1"), "A gets everything back");
});

test("what is saved while signed out joins the account at sign-in, and only that one", async () => {
  const b = browser();
  const page = await b.open();
  page.use("v1");
  await page.signIn("A");
  assert.deepEqual(onServer(b.of("A")), all("v1"));
  assert.deepEqual(page.records(), all("v1"));
  await page.auth.signOut();
  page.use("v2");
  await page.signIn("B");
  assert.deepEqual(onServer(b.of("B")), all("v2"));
});

test("a session that ran out clears the account's records, and a visitor's stay", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  b.endSession();
  const next = await b.open();
  assert.deepEqual(next.records(), all());
  next.use("v1");
  assert.deepEqual((await b.open()).records(), all("v1"));
});

test("an unreachable server clears nothing", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  b.setDown(true);
  assert.deepEqual((await b.open()).records(), all("jobA1"));
});

test("a page load under another account does not hand over the last one's records", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  b.switchSession("B");
  const next = await b.open();
  assert.deepEqual(next.records(), all());
  assert.deepEqual(onServer(b.of("B")), all());
});

test("changes waiting to go up are dropped when another tab changes the account", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  page.use("jobA1");
  // The other tab: A signed out, B signed in.
  b.switchSession("B");
  for (const [k, v] of [["find-jobs-saved", "[]"], ["vc-directory-filters", "[]"], ["vc-directory-seen", "{}"], ["find-jobs-records-owner", "B"]]) {
    b.data[k] = v;
    page.fire("storage", { key: k });
  }
  await wait(1700); // past every sync delay
  assert.equal(page.auth.currentAccount().id, "B");
  assert.deepEqual(page.records(), all());
  assert.deepEqual(onServer(b.of("B")), all());
});

test("a page brought back by the Back button reloads if the account changed meanwhile", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  page.fire("pageshow", { persisted: true });
  assert.equal(page.reloads(), 0);
  delete b.data["find-jobs-records-owner"];
  page.fire("pageshow", { persisted: true });
  assert.equal(page.reloads(), 1);
});

test("signing out waits for an upload already on its way", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  const release = b.hold("/sync/saved");
  page.use("jobA1");
  await wait(700); // the saved list has left, and has not arrived
  const out = page.auth.signOut();
  await wait(20);
  assert.ok(!b.calls.some((c) => c.route === "/auth/logout"));
  release();
  await out;
  assert.deepEqual(onServer(b.of("A")), all("jobA1"));
});

test("signing out sends again what failed to go up before", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  for (const r of ["/sync/saved", "/sync/filters", "/sync/seen"]) b.fail(r, true);
  page.use("jobA1");
  await wait(1700);
  for (const r of ["/sync/saved", "/sync/filters", "/sync/seen"]) b.fail(r, false);
  await page.auth.signOut();
  assert.deepEqual(onServer(b.of("A")), all("jobA1"));
});

test("a stuck or failing upload does not stop anyone signing out", async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  b.hold("/sync/saved");
  b.fail("/sync/filters", true);
  page.use("jobA1");
  await page.auth.signOut();
  assert.equal(page.auth.currentAccount(), null);
  assert.deepEqual(page.records(), all());
  await page.signIn("B");
  assert.deepEqual(onServer(b.of("B")), all());
});

for (const [route, event] of [["/auth/me", true], ["/sync", true], ["/sync", false]]) {
  test(`another tab signing out while ${route} loads${event ? "" : ", before its event arrives,"} leaves nothing behind`, async () => {
    const b = browser();
    const first = await b.open();
    await first.signIn("A");
    first.use("jobA1");
    await first.auth.signOut();
    await first.signIn("A");

    const release = b.hold(route, { answered: true });
    const page = await b.open({ wait: false });
    await wait(20);
    // The other tab's sign-out.
    b.endSession();
    Object.assign(b.data, { "find-jobs-saved": "[]", "vc-directory-filters": "[]", "vc-directory-seen": "{}" });
    delete b.data["find-jobs-records-owner"];
    const tell = () => ["find-jobs-saved", "vc-directory-filters", "vc-directory-seen", "find-jobs-records-owner"]
      .forEach((key) => page.fire("storage", { key }));
    if (event) tell();
    release();
    await wait(50);
    if (!event) tell();
    await wait(20);
    assert.equal(page.auth.currentAccount(), null);
    assert.deepEqual(page.records(), all());
    assert.ok(!JSON.stringify(b.data).includes("jobA1"));
    assert.equal(b.data["find-jobs-records-owner"], undefined);
  });
}

test("with storage full, an account's records still never pass for a visitor's", async () => {
  const b = browser();
  const first = await b.open();
  first.use("jobA1");
  b.fillStorage();
  await first.signIn("A");
  assert.deepEqual(first.records(), all("jobA1"));
  b.endSession();
  const next = await b.open();
  await next.signIn("B");
  assert.deepEqual(onServer(b.of("B")), all());
});

test("signing out offline is finished by the next page load", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  await wait(1700); // on the account
  b.fail("/auth/logout", true);
  await first.auth.signOut();

  const still = await b.open(); // the server still cannot be told
  assert.equal(still.auth.currentAccount(), null);
  assert.deepEqual(still.records(), all());
  b.fail("/auth/logout", false);
  const next = await b.open();
  assert.equal(next.auth.currentAccount(), null);
  assert.ok(b.calls.at(-1).route === "/auth/me" && b.calls.at(-1).session === null, "the session is over");
  await next.signIn("A");
  assert.equal((await b.open()).auth.currentAccount().id, "A", "signing in again sticks");
});

test("with storage full, records the account has no copy of still reach it", async () => {
  const b = browser();
  (await b.open()).use("jobA1");
  b.switchSession("A"); // signed in before this browser kept track of whose records it holds
  b.fillStorage();
  const page = await b.open();
  assert.deepEqual(page.records(), all("jobA1"));
  await wait(50);
  assert.deepEqual(onServer(b.of("A")).saved, ["jobA1"]);
  assert.deepEqual(onServer(b.of("A")).filters, ["jobA1"]);
});

test("a session that ends between /auth/me and /sync leaves the page signed out", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  const release = b.hold("/sync");
  const page = await b.open({ wait: false });
  await wait(20);
  b.endSession();
  release();
  await wait(50);
  assert.equal(page.auth.currentAccount(), null);
  assert.deepEqual(page.records(), all());
  assert.equal(b.data["find-jobs-records-owner"], undefined);
});

test("signing out offline with storage full is still finished later", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  await wait(1700);
  b.fillStorage();
  b.fail("/auth/logout", true);
  await first.auth.signOut();
  b.fail("/auth/logout", false);
  const next = await b.open();
  assert.equal(next.auth.currentAccount(), null);
  assert.deepEqual(next.records(), all());
});

// One lock for every tab, as the browser's own; a signal gives up a turn not yet begun.
async function withLocks(run) {
  let last = Promise.resolve();
  const before = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request(_, { signal }, fn) {
      let begun = false;
      const turn = last.then(() => { if (signal?.aborted) throw signal.reason; begun = true; return fn(); });
      last = turn.catch(() => {});
      return Promise.race([turn, new Promise((_, no) => signal?.addEventListener("abort", () => { if (!begun) no(signal.reason); }))]);
    },
  } });
  try { await run(); } finally {
    if (before) Object.defineProperty(navigator, "locks", before); else delete navigator.locks;
  }
}

test("a sign-in waits for another tab's late logout", () => withLocks(async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  b.fail("/auth/logout", true);
  await first.auth.signOut();
  b.fail("/auth/logout", false);
  const release = b.hold("/auth/logout");
  await b.open({ wait: false }); // the other tab, finishing the sign-out
  await wait(20);
  const signedIn = first.signIn("B");
  await wait(20);
  assert.ok(!b.calls.some((c) => c.body?.credential === "B"), "held back");
  release();
  await signedIn;
  assert.equal((await b.open()).auth.currentAccount().id, "B");
}));

test("a sign-in stuck in another tab does not stop anyone signing out", () => withLocks(async () => {
  const b = browser();
  const page = await b.open();
  await page.signIn("A");
  const stuck = b.hold("/auth/google");
  page.signIn("B"); // stands in for the other tab, holding the lock
  await wait(20);
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = () => timeout.call(AbortSignal, 50); // not the full ten seconds
  try { await page.auth.signOut(); } finally { AbortSignal.timeout = timeout; }
  assert.equal(page.auth.currentAccount(), null);
  assert.deepEqual(page.records(), all());
  stuck();
  await wait(20);
  assert.ok(!b.calls.some((c) => c.route === "/auth/logout"), "the abandoned sign-out never runs later");
  assert.equal(page.auth.currentAccount().id, "B");
}));

test("a late answer for A does not clear B's records, signed in from another tab", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  const release = b.hold("/sync");
  const page = await b.open({ wait: false });
  await wait(20);
  b.endSession();
  const saved = JSON.stringify([{ id: "jobB1", at: 1, job: { title: "Engineer" } }]);
  b.of("B").saved = JSON.parse(saved);
  Object.assign(b.data, { "find-jobs-saved": saved, "find-jobs-records-owner": "B" });
  b.onceRefused(() => b.switchSession("B"));
  release(); // A's /sync is refused: its session is over
  await wait(50);
  assert.equal(page.auth.currentAccount().id, "B");
  assert.equal(b.data["find-jobs-records-owner"], "B");
  assert.ok(b.data["find-jobs-saved"].includes("jobB1"));
});

test("filters are cleared at sign-out even after one failed to save", async () => {
  const b = browser();
  const first = await b.open();
  await first.signIn("A");
  first.use("jobA1");
  b.fillStorage();
  first.presets.save("Too many", { selected: {}, query: "jobA2" });
  await first.auth.signOut();
  const next = await b.open();
  assert.deepEqual(next.records(), all());
  await next.signIn("B");
  assert.deepEqual(onServer(b.of("B")), all());
});
