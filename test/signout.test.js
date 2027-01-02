"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Readable } = require("node:stream");

function loadAccountApi(mockAccountStore) {
  const sandbox = {
    require: (name) => {
      if (name === "./match-store.cjs") return { createStore: () => ({}), poolFromEnv: () => ({}) };
      if (name === "./account-store.cjs") return { createAccountStore: () => mockAccountStore };
      if (name === "./usage-store.cjs") return { createUsageStore: () => ({}), isUnlimited: () => false };
      if (name === "./google-id.cjs") return { verifyGoogleIdToken: async () => ({}) };
      if (name === "./file-store.cjs") return { createFileStore: () => null, readUpload: () => null, keyFor: () => "" };
      if (name === "../../shared/description") return { toPlainText: (s) => s };
      if (name === "../../shared/jev") return { RUBRIC_VERSION: 1 };
      return require(name);
    },
    process,
    Buffer,
    URL,
    URLSearchParams,
    console: { info: () => {}, warn: () => {}, error: () => {} },
    module: { exports: {} },
  };
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../aws/lambda/account-api.cjs"), "utf8"),
    sandbox
  );
  return sandbox.module.exports.createAccountApi({ getDescription: async () => null });
}

function jsonReq(method, body, headers = {}) {
  const payload = JSON.stringify(body);
  const req = Readable.from([Buffer.from(payload)]);
  req.method = method;
  req.headers = {
    "content-type": "application/json",
    "x-forwarded-proto": "https",
    cookie: "fj_session=tok_abc",
    ...headers,
  };
  return req;
}

test("POST /api/auth/logout clears cookie and returns 200 on success", async () => {
  let receivedToken = null;
  const api = loadAccountApi({
    async signOut(token) {
      receivedToken = token;
    },
  });

  const [status, body, headers] = await api.handle(
    jsonReq("POST", {}),
    "/api/auth/logout",
    new URLSearchParams()
  );

  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(receivedToken, "tok_abc");
  assert.ok(headers && headers["set-cookie"]);
  assert.match(headers["set-cookie"], /fj_session=;/);
  assert.match(headers["set-cookie"], /Max-Age=0/);
});

test("POST /api/auth/logout still clears cookie when session delete fails, while reporting 500", async () => {
  const api = loadAccountApi({
    async signOut() {
      throw new Error("db connection lost");
    },
  });

  const [status, body, headers] = await api.handle(
    jsonReq("POST", {}),
    "/api/auth/logout",
    new URLSearchParams()
  );

  assert.equal(status, 500);
  assert.ok(body && typeof body.error === "string" && body.error.length > 0);
  assert.ok(headers && headers["set-cookie"]);
  assert.match(headers["set-cookie"], /fj_session=;/);
  assert.match(headers["set-cookie"], /Max-Age=0/);
});

test("web/src/lib/auth.js signOut keeps account on failure and signs out after retry succeeds", async () => {
  const src = fs.readFileSync(require.resolve("../web/src/lib/auth.js"), "utf8");
  const transformed = src
    .replace(/^import .*$/gm, "")
    .replace(/export\s+async\s+function\s+/g, "async function ")
    .replace(/export\s+function\s+/g, "function ")
    .replace(/export\s+const\s+/g, "const ")
    + "\nmodule.exports = { signOut, requestResumeSignIn, currentAccount, clearSignOutError, getState: () => state, signedIn };\n";

  const nextResponses = [];
  const sandbox = {
    useSyncExternalStore: (_sub, snap) => snap(),
    seenStore: { all: () => ({}), merge: () => {} },
    presets: { all: () => [], replaceAll: () => {} },
    saved: { replaceAll: () => {} },
    savedItems: () => [],
    adoptName: () => {},
    visitorId: () => "v1",
    fetch: async (url) => {
      const next = nextResponses.shift();
      if (!next) throw new Error("unexpected fetch: " + url);
      if (next.networkError) throw new Error(next.networkError);
      return {
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        json: async () => next.body,
      };
    },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    module: { exports: {} },
  };
  vm.runInNewContext(transformed, sandbox);
  const auth = sandbox.module.exports;

  const acct = { id: "u1", email: "dev@example.com", name: "Dev" };
  auth.signedIn(acct);
  assert.deepEqual(auth.currentAccount(), acct);

  // 1) Server returns 500 -> account stays signed in, error surfaced
  nextResponses.push({ status: 500, body: { error: "Could not sign out right now. Please try again." } });
  const failed = await auth.signOut();
  assert.equal(failed, false);
  assert.deepEqual(auth.currentAccount(), acct);
  assert.equal(auth.getState().signingOut, false);
  assert.match(auth.getState().signOutError, /Could not sign out/);

  // The cookie is gone by now, so a resume upload must still be able to ask for sign-in
  auth.requestResumeSignIn();
  assert.equal(auth.getState().signInOpen, true);
  assert.deepEqual(auth.currentAccount(), acct);

  // 2) Retry succeeds -> account cleared and error cleared
  nextResponses.push({ status: 200, body: { ok: true } });
  const succeeded = await auth.signOut();
  assert.equal(succeeded, true);
  assert.equal(auth.currentAccount(), null);
  assert.equal(auth.getState().signingOut, false);
  assert.equal(auth.getState().signOutError, "");
});
