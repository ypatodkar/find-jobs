const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Readable } = require("node:stream");

function fixture(assess, limit = 8, saveMatch = async () => ({ score: 50 }), getMatch = async () => ({ score: 50 })) {
  let now = Date.parse("2026-12-06T23:59:57Z");
  const charges = [], refunds = [];
  const modules = {
    "./match-store.cjs": { poolFromEnv: () => ({}), createStore: () => ({
      body: async () => "fictional resume", saveMatch, getMatch,
    }) },
    "./account-store.cjs": { createAccountStore: () => ({ fromSession: async id => ({ id }) }) },
    "./usage-store.cjs": { isUnlimited: () => false, createUsageStore: () => ({
      take: async (id, at) => { charges.push([id, at]); return {}; },
      refund: async (id, at) => { refunds.push([id, at]); },
    }) },
    "./intelligence/domain.cjs": require("../aws/lambda/intelligence/domain.cjs"),
    "./intelligence/api.cjs": require("../aws/lambda/intelligence/api.cjs"),
    "node:util": require("node:util"),
    "./google-id.cjs": {}, "./file-store.cjs": {},
    "../../shared/description": { toPlainText: html => html },
    "../../shared/jev": { assess: (_resume, _job, opts) => assess(opts.reserveModelCall) },
  };
  const sandbox = { module: { exports: {} }, require: id => modules[id], Buffer, Date: { now: () => now } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../aws/lambda/account-api.cjs"), "utf8"), sandbox);
  const api = sandbox.module.exports.createAccountApi({
    env: { TYPESAFE_API_KEY: "test", MATCH_HOURLY_BUDGET: limit },
    getDescription: async () => ({ html: "example requirement ".repeat(12) }),
  });
  return {
    charges, refunds, advance: ms => { now += ms; },
    run: (id, jobId = "example", force = true, title = "") => {
      const req = Readable.from([Buffer.from(JSON.stringify({ job_id: jobId, resume_id: "resume", force, title }))]);
      req.headers = { cookie: "fj_session=" + id, "content-type": "application/json" };
      req.method = "POST";
      return api.handle(req, "/api/match", new URLSearchParams());
    },
  };
}

test("interrupted batches limit retries for one account while another can finish", async () => {
  let interrupt = true;
  const f = fixture(reserve => {
    reserve(false)(); // Initial request was too large and returned its slot.
    reserve(true);
    if (interrupt) throw new Error("later batch failed");
    return {};
  });
  await assert.rejects(f.run("a"), /later batch failed/);
  await assert.rejects(f.run("a"), /later batch failed/);
  await assert.rejects(f.run("a"), { status: 429 });
  interrupt = false;
  for (let i = 0; i < 3; i++) assert.equal((await f.run("b"))[0], 200);
  assert.equal(f.refunds.length, 2);
  f.advance(3600000);
  assert.equal((await f.run("a"))[0], 200);
});

test("a failure across UTC midnight refunds the exact original debit", async () => {
  const f = fixture(() => { f.advance(10000); throw new Error("provider timeout"); });
  await assert.rejects(f.run("midnight"), /provider timeout/);
  assert.deepEqual(f.refunds, [["midnight", Date.parse("2026-12-06T23:59:57Z")]]);
  assert.deepEqual(f.refunds, f.charges);
});

test("save retries reuse a validated result while paid batches remain attributed to the account", async () => {
  let unavailable = true, assessments = 0;
  const f = fixture(reserve => {
    assessments++;
    reserve(false)();
    reserve(true);
    return {};
  }, 4, async () => {
    if (unavailable) throw new Error("save failed");
    return { score: 50 };
  });
  await assert.rejects(f.run("a"), /save failed/);
  await assert.rejects(f.run("a"), /save failed/);
  assert.equal(assessments, 1);
  await assert.rejects(f.run("a", "other"), { status: 429 });
  assert.deepEqual(f.refunds, f.charges);
  unavailable = false;
  assert.equal((await f.run("a"))[0], 200);
  assert.equal(assessments, 1); // The unrelated job reached its account limit before the debit.
  assert.equal((await f.run("a", "other"))[0], 200);
});

test("a full model pool refuses fresh work before debiting and still permits a save retry", async () => {
  let unavailable = true, assessments = 0;
  const f = fixture(reserve => { assessments++; reserve(false); return {}; }, 1, async () => {
    if (unavailable) throw new Error("save failed");
    return { score: 50 };
  });
  await assert.rejects(f.run("a"), /save failed/);
  await assert.rejects(f.run("b"), { status: 429 });
  assert.equal(f.charges.length, 1);
  unavailable = false;
  assert.equal((await f.run("a"))[0], 200);
  assert.equal(assessments, 1);
  assert.equal(f.charges.length, 1);
});

test("concurrent retries share one assessment and daily debit", async () => {
  const f = fixture(reserve => { reserve(false); return {}; });
  const results = await Promise.all([f.run("a"), f.run("a")]);
  assert.deepEqual(results.map(r => r[0]), [200, 200]);
  assert.equal(f.charges.length, 1);
});

test("undecodable initial provider successes also exhaust an account's unfinished-call share", async () => {
  const f = fixture(reserve => { reserve(false); throw new Error("unreadable response"); }, 4);
  await assert.rejects(f.run("a"), /unreadable response/);
  await assert.rejects(f.run("a"), { status: 429 });
  await assert.rejects(f.run("b"), /unreadable response/);
  assert.deepEqual(f.charges, f.refunds);
  assert.equal(f.charges.length, 2);
});

test("readable matches recover lost acknowledgements during a write outage", async () => {
  for (const newer of [false, true]) {
    let stored, writes = 0;
    const f = fixture(reserve => { reserve(false); return { score: 50 }; }, 4, async (_r, _j, result, _h, at) => {
      writes++;
      stored = { ...result, checkedAt: at + Number(newer), feedback: { rating: "up" } };
      throw new Error("write acknowledgement lost");
    }, async () => stored);
    await assert.rejects(f.run("a"), /acknowledgement lost/);
    const [status, recovered] = await f.run("a", "example", false);
    assert.equal(status, 200);
    assert.deepEqual(recovered.feedback, { rating: "up" });
    assert.equal(writes, 1);
    assert.equal(f.charges.length, 1);
    await assert.rejects(f.run("a", "other"), /acknowledgement lost/);
  }
});

test("one newer version settles at most one superseded attempt", async () => {
  let winner = null;
  const f = fixture(reserve => { reserve(false); return { score: 60 }; }, 8,
    async () => { throw new Error("write failed"); }, async () => winner);
  for (const title of ["First title", "Second title"]) {
    await assert.rejects(f.run("a", "example", true, title), /write failed/);
  }
  winner = { score: 70, checkedAt: Date.parse("2026-12-06T23:59:58Z") };
  for (const title of ["First title", "Second title"]) {
    assert.equal((await f.run("a", "example", false, title))[1].score, 70);
  }
  await assert.rejects(f.run("a", "third"), /write failed/);
  await assert.rejects(f.run("a", "fourth"), { status: 429 });
});
