// Fetch a page of a website that was found on another one. Such an address can point
// anywhere, so only public HTTP(S) ones are opened, and the address that was checked is
// the one connected to: the lookup that opens the connection makes the check itself.
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const net = require("node:net");
const zlib = require("node:zlib");
const { pipeline } = require("node:stream");

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// Like fetch, keep what arrived of a page whose compressed data ends early.
const gunzip = () => zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
const DECODERS = {
  gzip: gunzip,
  "x-gzip": gunzip,
  deflate: () => zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  br: () => zlib.createBrotliDecompress({ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }),
};
// Connections of their own, so one that something else opened unchecked is never reused.
const AGENTS = { "http:": new http.Agent({ keepAlive: true }), "https:": new https.Agent({ keepAlive: true }) };

function privateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  // Public IPv6 unicast; reject loopback, link-local, private and mapped IPv4.
  return !/^[23][0-9a-f]{3}:/i.test(address);
}

// The address as a URL, or an error when it is not a public website's: another protocol
// or port, a user name in it, or a private IP address written out.
function publicUrl(raw) {
  const url = new URL(raw);
  const standardPort = !url.port || url.port === "80" || url.port === "443";
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !standardPort) {
    throw new Error("Only public HTTP(S) addresses are fetched");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // Node opens a written-out IP address without a lookup.
  if (net.isIP(host) && privateAddress(host)) throw new Error("Private address rejected");
  return url;
}

// dns.lookup for a connection: a name with any private address gets an error instead.
function publicLookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (err, addresses) => {
    if (err) return done(err);
    if (!addresses.length || addresses.some(({ address }) => privateAddress(address))) return done(new Error("Private address rejected"));
    return options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family);
  });
}

function open(url, headers, signal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    client.get(url, { headers, signal, lookup: publicLookup, agent: AGENTS[url.protocol] }, resolve)
      .on("error", reject)
      // Without this, such an answer closes the connection and the promise never settles.
      .on("upgrade", (res, socket) => { socket.destroy(); reject(new Error("Unexpected protocol upgrade")); });
  });
}

// What unpacks an answer, in order: "gzip, br" was packed with gzip first, so br comes off
// first. Like fetch, an answer with a coding nobody knows is left as it is.
function decoders(contentEncoding = "") {
  const codings = contentEncoding.toLowerCase().split(",").map((coding) => coding.trim()).filter(Boolean);
  if (codings.length > 5) throw new Error("Too many content encodings");
  return codings.every((coding) => Object.hasOwn(DECODERS, coding)) ? codings.reverse().map((coding) => DECODERS[coding]()) : [];
}

// The body up to maxBytes, counted after unpacking: a small answer can unpack to a huge one.
async function readBody(res, { maxBytes, truncate }) {
  const unpack = decoders(res.headers["content-encoding"]);
  const stream = unpack.length ? pipeline(res, ...unpack, () => {}) : res;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      if (!truncate) throw new Error(`Page exceeds ${maxBytes} bytes`);
      chunks.push(chunk.subarray(0, chunk.length - (bytes - maxBytes)));
      break;
    }
    chunks.push(chunk);
  }
  res.destroy();
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Reads a public page, following redirects and checking each one.
 *   timeout       milliseconds for each request, its body included
 *   totalTimeout  milliseconds for all of them together, in place of timeout
 *   maxBytes      size of the body; a longer one is an error, or is cut off with `truncate`
 *   redirects     how many are followed
 *   stopAt        a redirect to a URL this accepts is not opened: the answer has no body
 */
async function readPublicPage(raw, { headers, timeout, totalTimeout, maxBytes, truncate = false, redirects, stopAt = () => false }) {
  let url = publicUrl(raw);
  const whole = totalTimeout && AbortSignal.timeout(totalTimeout);
  for (let followed = 0; ; followed++) {
    // The headers that fetch adds, because a site can answer differently without them.
    const sent = { "accept-language": "*", "sec-fetch-mode": "cors", "accept-encoding": "gzip, br", ...headers };
    const res = await open(url, sent, whole || AbortSignal.timeout(timeout));
    const status = res.statusCode;
    if (REDIRECTS.has(status) && res.headers.location) {
      res.destroy();
      if (followed === redirects) throw new Error("Too many redirects");
      // Node gives a header's bytes as Latin-1; an address like /café is sent as UTF-8.
      const next = new URL(Buffer.from(res.headers.location, "latin1").toString("utf8"), url);
      if (stopAt(next.href)) return { status, url: next.href, body: "" };
      url = publicUrl(next);
      continue;
    }
    if (status < 200 || status > 299) { res.destroy(); return { status, url: url.href, body: "" }; }
    return { status, url: url.href, body: await readBody(res, { maxBytes, truncate }) };
  }
}

module.exports = { readPublicPage, privateAddress };
