// The one way careers.js and portfolio.js open a page of an outside website.
// Nothing here leaves the computer: names resolve to the addresses a test gives them, and
// a connection to a public address reaches a local server instead.
const test = require("node:test");
const assert = require("node:assert/strict");
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const zlib = require("node:zlib");
const { readPublicPage } = require("../scraper/public-page");
const { readPage, resolveCareers } = require("../scraper/careers");
const { extractPortfolio } = require("../scraper/portfolio");

const PUBLIC = "93.184.216.34";
const LIMITS = { timeout: 5000, maxBytes: 1000, redirects: 3 };

/** `names` maps a host to its addresses or to "no answer", `pages` a URL to what the site answers. */
async function internet(t, names, pages) {
  const seen = { requests: [], lookups: [], connected: [] };
  const server = http.createServer((req, res) => {
    const url = `http://${req.headers.host}${req.url}`;
    seen.requests.push(url);
    const { status = 200, headers = {}, body = "" } = pages[url] || { status: 404 };
    res.writeHead(status, headers).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  t.mock.method(dns, "lookup", (host, options, done) => {
    seen.lookups.push(host);
    if (names[host] === "no answer") return;
    const addresses = (names[host] || []).map((address) => ({ address, family: net.isIP(address) }));
    setImmediate(done, addresses.length ? null : new Error(`No address for ${host}`), addresses);
  });
  // The real connection, which asks for the address itself. Only where it then goes is changed.
  t.mock.method(http.Agent.prototype, "createConnection", (options) => net.connect({
    ...options, port: server.address().port,
    lookup: (host, opts, done) => options.lookup(host, opts, (err, addresses) => {
      if (err) return done(err);
      seen.connected.push(...addresses.map(({ address }) => address));
      return done(null, [{ address: "127.0.0.1", family: 4 }]);
    }),
  }));
  t.mock.method(https.Agent.prototype, "createConnection", () => { throw new Error("No HTTPS in this test"); });
  return seen;
}

test("a public page is read, and the address that was checked is the one connected to", async (t) => {
  const seen = await internet(t, { "acme.test": [PUBLIC] }, {
    "http://acme.test/": { headers: { "content-encoding": "gzip" }, body: zlib.gzipSync("<p>héllo</p>") },
  });
  assert.deepEqual(await readPublicPage("http://acme.test/", LIMITS), { status: 200, url: "http://acme.test/", body: "<p>héllo</p>" });
  assert.deepEqual(seen.connected, [PUBLIC]);
  assert.deepEqual(seen.lookups, ["acme.test"], "one lookup, so a second answer cannot differ");
  assert.deepEqual(await readPublicPage("http://acme.test/none", LIMITS), { status: 404, url: "http://acme.test/none", body: "" });
});

test("a name with a private address is never connected to", async (t) => {
  const names = {
    "lan.test": ["10.0.0.5"], "metadata.test": ["169.254.169.254"], "six.test": ["::1"],
    "mapped.test": ["::ffff:127.0.0.1"], "mixed.test": [PUBLIC, "192.168.1.1"],
  };
  const seen = await internet(t, names, {});
  for (const host of Object.keys(names)) await assert.rejects(readPublicPage(`http://${host}/`, LIMITS), /Private address rejected/, host);
  assert.deepEqual([seen.requests, seen.connected], [[], []]);
});

test("only HTTP(S) on a standard port is opened, and no private address written out", async (t) => {
  const seen = await internet(t, { "acme.test": [PUBLIC] }, {});
  for (const url of ["http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://[::ffff:10.0.0.1]/"]) {
    await assert.rejects(readPublicPage(url, LIMITS), /Private address rejected/, url);
  }
  for (const url of ["ftp://acme.test/", "file:///etc/passwd", "http://acme.test:8080/", "http://me:secret@acme.test/"]) {
    await assert.rejects(readPublicPage(url, LIMITS), /Only public HTTP\(S\)/, url);
  }
  assert.deepEqual([seen.requests, seen.lookups], [[], []]);
});

test("every redirect is checked like the first address", async (t) => {
  const to = (location) => ({ status: 302, headers: { location } });
  const seen = await internet(t, { "acme.test": [PUBLIC], "www.acme.test": [PUBLIC], "lan.test": ["10.0.0.5"] }, {
    "http://acme.test/": to("http://www.acme.test/a"),
    "http://www.acme.test/a": to("/b"),
    "http://www.acme.test/b": { body: "arrived" },
    "http://acme.test/lan": to("http://lan.test/admin"),
    "http://acme.test/ip": to("http://127.0.0.1/admin"),
    "http://acme.test/port": to("http://acme.test:22/"),
    "http://acme.test/loop": to("/loop"),
  });
  assert.deepEqual(await readPublicPage("http://acme.test/", LIMITS), { status: 200, url: "http://www.acme.test/b", body: "arrived" });
  await assert.rejects(readPublicPage("http://acme.test/lan", LIMITS), /Private address rejected/);
  await assert.rejects(readPublicPage("http://acme.test/ip", LIMITS), /Private address rejected/);
  await assert.rejects(readPublicPage("http://acme.test/port", LIMITS), /Only public HTTP\(S\)/);
  assert.ok(!seen.requests.some((url) => url.includes("admin")));
  seen.requests.length = 0;
  await assert.rejects(readPublicPage("http://acme.test/loop", LIMITS), /Too many redirects/);
  assert.equal(seen.requests.length, 1 + LIMITS.redirects);
});

test("a redirect to an address with accents is followed, written out or encoded", async (t) => {
  const utf8 = (text) => Buffer.from(text).toString("latin1"); // the bytes, as Node takes them for a header
  await internet(t, { "acme.test": [PUBLIC] }, {
    "http://acme.test/raw": { status: 302, headers: { location: utf8("/café") } },
    "http://acme.test/encoded": { status: 302, headers: { location: "/caf%C3%A9" } },
    "http://acme.test/caf%C3%A9": { body: "arrived" },
  });
  for (const path of ["raw", "encoded"]) assert.equal((await readPublicPage(`http://acme.test/${path}`, LIMITS)).body, "arrived", path);
});

test("every way a page can be packed is unpacked, and its size counted after that", async (t) => {
  const { gzipSync, brotliCompressSync, deflateSync } = zlib;
  const page = (encoding, body) => ({ headers: { "content-encoding": encoding }, body });
  await internet(t, { "acme.test": [PUBLIC] }, {
    "http://acme.test/br": page("br", brotliCompressSync("héllo")),
    "http://acme.test/deflate": page("deflate", deflateSync("héllo")),
    "http://acme.test/x-gzip": page("X-GZIP", gzipSync("héllo")),
    "http://acme.test/both": page("gzip, br", brotliCompressSync(gzipSync("héllo"))),
    "http://acme.test/unknown": page("identity", "héllo"),
    "http://acme.test/long": page("gzip, br", brotliCompressSync(gzipSync("x".repeat(500_000)))),
    "http://acme.test/many": page("gzip,gzip,gzip,gzip,gzip,gzip", "x"),
  });
  for (const path of ["br", "deflate", "x-gzip", "both", "unknown"]) {
    assert.equal((await readPublicPage(`http://acme.test/${path}`, LIMITS)).body, "héllo", path);
  }
  await assert.rejects(readPublicPage("http://acme.test/long", LIMITS), /exceeds 1000 bytes/);
  await assert.rejects(readPublicPage("http://acme.test/many", LIMITS), /Too many content encodings/);
});

test("an answer that switches to another protocol is an error", { timeout: 5000 }, async (t) => {
  await internet(t, { "acme.test": [PUBLIC] }, {
    "http://acme.test/": { status: 101, headers: { connection: "upgrade", upgrade: "websocket" } },
  });
  await assert.rejects(readPublicPage("http://acme.test/", LIMITS), /Unexpected protocol upgrade/);
});

test("a long page is refused or cut off by its unpacked size, and a slow one is given up", async (t) => {
  await internet(t, { "acme.test": [PUBLIC], "slow.test": "no answer" }, {
    "http://acme.test/": { headers: { "content-encoding": "gzip" }, body: zlib.gzipSync("x".repeat(500_000)) },
  });
  await assert.rejects(readPublicPage("http://acme.test/", LIMITS), /exceeds 1000 bytes/);
  assert.equal((await readPublicPage("http://acme.test/", { ...LIMITS, truncate: true })).body, "x".repeat(1000));
  await assert.rejects(readPublicPage("http://slow.test/", { ...LIMITS, totalTimeout: 20 }), { name: "AbortError" });
});

test("careers discovery reads its pages this way, and does not open a careers system", async (t) => {
  const seen = await internet(t, { "acme.test": [PUBLIC], "lan.test": ["10.0.0.5"] }, {
    "http://acme.test/careers": { body: '<a href="/jobs">Jobs</a><a href="http://careers.lan.test/">Inside</a>' },
    "http://acme.test/jobs": { status: 302, headers: { location: "https://jobs.lever.co/acme" } },
  });
  const found = await resolveCareers({ careersUrl: "http://acme.test/careers", meta: {} });
  assert.deepEqual(found.candidates.map((c) => [c.ats, c.slug]), [["lever", "acme"]]);
  assert.deepEqual(seen.requests, ["http://acme.test/careers", "http://acme.test/jobs"]);
  await assert.rejects(readPage("http://lan.test/"), /Private address rejected/);
  await assert.rejects(readPage("http://acme.test/gone"), /Careers HTTP 404/);
});

test("portfolios are read this way too", async (t) => {
  const seen = await internet(t, { "firm.test": [PUBLIC], "lan.test": ["10.0.0.5"] }, {
    "http://firm.test/portfolio": { body: '<a href="https://eka.care">Eka</a>' },
  });
  assert.deepEqual(await extractPortfolio({ portfolio: "http://firm.test/portfolio" }), [{ website: "eka.care", name: "Eka" }]);
  await assert.rejects(extractPortfolio({ portfolio: "http://lan.test/portfolio" }), /both unreachable/);
  assert.deepEqual(seen.requests, ["http://firm.test/portfolio"]);
});
