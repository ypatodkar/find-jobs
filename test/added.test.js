// When a role was added to the list: kept by the registry, published with the row, and
// read by the Added filter and the Recently added order.
const test = require("node:test");
const assert = require("node:assert/strict");
const { emptyState } = require("../scraper/registry");
const { refreshRegistry } = require("../scraper/registry-pipeline");
const { allJobsPayload } = require("../scraper/pipeline");

const boards = { vc: { platform: "consider", host: "jobs.vc.test" } };
const role = (n, posted) => ({ job_id: `acme_ashby_${n}`, company: "Acme", title: `Engineer ${n}`, city: "New York", url: `https://jobs.ashbyhq.com/acme/${n}`, posted, source: "ats" });

async function refresh(state, now, jobs) {
  return refreshRegistry(state, () => {}, {
    now, boards, boardDelayMs: 0, repairLimit: 0,
    scrapeFirm: async () => ({ status: "ok", jobs }),
    fetchAll: async (entries) => new Map(entries.map((e) => [e.key, { ok: true, jobs }])),
  });
}

test("a first reading goes by posting date; roles found later by when they were found", async () => {
  const state = emptyState(), first = role(1, "2026-11-01T00:00:00Z");
  await refresh(state, "2026-12-01T00:00:00.000Z", [first]);
  const result = await refresh(state, "2026-12-02T00:00:00.000Z", [first, role(2, "2026-11-20T00:00:00Z")]);
  const added = Object.fromEntries(allJobsPayload(result).jobs.map((j) => [j.job_id, j.added]));
  assert.deepEqual(added, { acme_ashby_1: "2026-11-01T00:00:00Z", acme_ashby_2: "2026-12-02T00:00:00.000Z" });
});

test("a role that closes and opens again counts as new", async () => {
  const state = emptyState(), one = role(1, "2026-11-01T00:00:00Z"), two = role(2, "2026-11-02T00:00:00Z");
  await refresh(state, "2026-12-01T00:00:00.000Z", [one, two]);
  await refresh(state, "2026-12-02T00:00:00.000Z", [one]);
  const result = await refresh(state, "2026-12-03T00:00:00.000Z", [one, two]);
  assert.equal(result.firms.vc.jobs.find((j) => j.job_id === two.job_id).added, "2026-12-03T00:00:00.000Z");
});

test("the Added filter, its URL and the Recently added order", async () => {
  const { dimensions, emptyFilters, filterJobs, stateToSearch, urlToState } = await import("../web/src/lib/filters.js");
  const { sortJobs } = await import("../web/src/lib/jobs.js");
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const rows = [{ title: "Old", added: daysAgo(20) }, { title: "Recent", added: daysAgo(2) }, { title: "New", added: daysAgo(0) }, { title: "Unknown" }]
    .map((j) => ({ company: "Acme", posted: daysAgo(30), ...j }));
  const titles = (list) => list.map((j) => j.title);
  assert.deepEqual(titles(filterJobs(rows, { ...emptyFilters(), added: "3" }, [])), ["Recent", "New"]);
  assert.deepEqual(titles(sortJobs(rows, "added")), ["New", "Recent", "Old", "Unknown"]);

  const dims = dimensions();
  const search = stateToSearch("", dims, { ...emptyFilters(), added: "3" }, 1, "flat");
  assert.equal(search, "?added=3");
  assert.equal(urlToState(search, dims).filters.added, "3");
  assert.equal(stateToSearch(search, dims, emptyFilters(), 1, "flat"), "");
});
