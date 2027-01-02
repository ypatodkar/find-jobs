const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { emptyState, observeCompany, confirmDomain, seedResults, seedPayload, loadState, atomicJson, withStateLock } = require("../scraper/registry");
const { refreshRegistry, recordSuccess } = require("../scraper/registry-pipeline");
const { discoverPortfolios } = require("../scraper/portfolio");
const { resolveCareers, privateAddress } = require("../scraper/careers");
const { fetchCompany, detectAts } = require("../scraper/ats");
const { mergeJobs } = require("../scraper/pipeline");
const { splitDescriptions } = require("../scraper/scrape");
const { labelJobs, contentHash, RUBRIC_VERSION } = require("../scraper/classify");

const initial = "2026-10-01T00:00:00.000Z";
const now = "2026-10-02T00:00:00.000Z";
const boards = { vc: { platform: "consider", host: "jobs.vc.test" } };
const job = (extra = {}) => ({ job_id: "j1", company: "Acme", title: "Software Engineer", city: "Remote", url: "https://jobs.ashbyhq.com/acme/job-1", domain: "acme.test", staffCount: 100, size: "51-200", source: "ats", description: "A complete description", ...extra });
function seeded() {
  const state = emptyState();
  seedResults(state, { scrapedAt: initial, firms: { vc: { status: "ok", jobs: [job()] } } }, {}, boards);
  return state;
}
function options(extra = {}) {
  return {
    now, boards, boardDelayMs: 0,
    scrapeFirm: async () => { throw new Error("unexpected discovery"); },
    fetchAll: async (entries) => new Map(entries.map((e) => [e.key, { ok: true, jobs: [job()] }])),
    resolveCareers: async () => ({ candidates: [], errors: [] }),
    ...extra,
  };
}

test("ordinary refresh skips weekly discovery and fetches each saved ATS once", async () => {
  const state = seeded();
  observeCompany(state, job(), { now: initial, firmId: "second" });
  let calls = 0;
  const result = await refreshRegistry(state, () => {}, options({ fetchAll: async (entries) => {
    calls++; assert.equal(entries.length, 1);
    return new Map([[entries[0].key, { ok: true, jobs: [job()] }]]);
  } }));
  assert.equal(calls, 1);
  assert.equal(result.discovery.attempted, 0);
  assert.equal(result.firms.vc.jobs.length, 1);
  assert.equal(result.firms.vc.jobs[0].lastVerifiedAt, now);
});

test("successful zero jobs closes listings while the company remains monitored", async () => {
  const state = seeded();
  const result = await refreshRegistry(state, () => {}, options({ fetchAll: async () => new Map([["ashby:acme", { ok: true, jobs: [] }]]) }));
  assert.equal(result.firms.vc.jobs.length, 0);
  assert.equal(Object.keys(state.companies).length, 1);
  assert.equal(state.companies["ashby:acme"].lastSuccessAt, now);
  let monitored = false;
  await refreshRegistry(state, () => {}, options({ fetchAll: async (entries) => {
    monitored = entries.some((e) => e.key === "ashby:acme");
    return new Map([["ashby:acme", { ok: true, jobs: [] }]]);
  } }));
  assert.equal(monitored, true);
});

test("a retained posting keeps its captured homepage until a successful ATS refresh", async () => {
  for (const domain of ["https://acme.test", undefined]) {
    const state = seeded();
    const co = state.companies["ashby:acme"];
    // A successful observation captures the link. Older snapshots only have domain.
    if (domain) recordSuccess(co, { jobs: [job({ url: "https://acme.test/jobs/1" })] }, initial);
    // Simulate a maintainer confirming a new domain between ATS refreshes.
    co.meta.domain = "new-acme.test";

    const failed = await refreshRegistry(state, () => {}, options({ fetchAll: async () =>
      new Map([[co.key, { ok: false, reason: "timeout" }]]) }));
    assert.equal(failed.firms.vc.jobs[0].employerHomepage, domain);

    const fresh = await refreshRegistry(state, () => {}, options({ fetchAll: async ([entry]) =>
      new Map([[co.key, { ok: true, jobs: [job({ domain: entry.meta.domain, url: "https://new-acme.test/jobs/1" })] }]]) }));
    assert.equal(fresh.firms.vc.jobs[0].employerHomepage, "https://new-acme.test");
  }
});

test("the employer can identify its homepage in an ATS-hosted posting", () => {
  const co = seeded().companies["ashby:acme"];
  for (const [description, expected] of [
    ['Visit <a href="https://acme.test/">Acme</a>.', "https://acme.test"],
    ['Visit <a href="https://acme.test">our website</a>.', "https://acme.test"],
    ['Visit <a href="https://acme.test/">a partner</a>.', undefined],
    ['Visit <a href="https://other.test/">our website</a>.', undefined],
    ["", undefined],
  ]) {
    recordSuccess(co, { jobs: [job({ description })] }, now);
    assert.equal(co.lastJobs[0].employerHomepage, expected);
  }
});

test("an embedded Greenhouse fallback uses the company's explicit homepage link", async () => {
  const row = job({ source: "board", url: "https://boards.greenhouse.io/embed/job_app?for=acme&token=1",
    description: 'Read more on <a href="https://acme.test/">our website</a>.' });
  const result = await refreshRegistry(emptyState(), () => {}, options({
    scrapeFirm: async () => ({ status: "ok", jobs: [row] }), fetchAll: async () => new Map(),
  }));
  assert.equal(result.firms.vc.jobs[0].employerHomepage, "https://acme.test");
});

test("successful VC discovery captures the homepage for a board-only posting", async () => {
  const row = job({ source: "board", url: "https://acme.test/jobs/1", domain: "https://acme.test/private?token=123" });
  const state = emptyState();
  const result = await refreshRegistry(state, () => {}, options({ discoveryOnly: true,
    scrapeFirm: async () => ({ status: "ok", jobs: [row] }) }));
  assert.equal(result.firms.vc.jobs[0].employerHomepage, "https://acme.test");
  assert.equal(state.boards.vc.jobs[0].employerHomepage, "https://acme.test");
});

test("a failed first ATS fetch keeps the discovery posting without its unsupported homepage", async () => {
  const row = job({ source: "board", domain: "unrelated.test" });
  const state = emptyState();
  const result = await refreshRegistry(state, () => {}, options({
    scrapeFirm: async () => ({ status: "ok", jobs: [row] }),
    fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "timeout" }]]),
  }));
  const [posting] = result.firms.vc.jobs;
  assert.equal(posting.job_id, row.job_id);
  assert.equal(posting.stale, true);
  assert.equal(posting.employerHomepage, undefined);
  assert.equal(state.boards.vc.jobs[0].employerHomepage, undefined);
});

test("ATS timeout preserves last successful jobs, descriptions and verification time", async () => {
  const state = seeded();
  const result = await refreshRegistry(state, () => {}, options({ fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "timeout", jobs: [] }]]) }));
  assert.equal(result.enrichment.retained, 1);
  assert.equal(result.firms.vc.jobs[0].lastVerifiedAt, initial);
  assert.equal(result.firms.vc.jobs[0].stale, true);
  const descriptions = splitDescriptions(result);
  assert.equal(descriptions.j1, "A complete description");
  assert.equal(state.companies["ashby:acme"].lastJobs[0].description, "A complete description", "publishing must not mutate durable jobs");
});

test("an invalid successful response is not interpreted as an empty board", async () => {
  const state = seeded();
  const result = await refreshRegistry(state, () => {}, options({ fetchAll: async () => new Map([["ashby:acme", { ok: true }]]) }));
  assert.equal(result.firms.vc.jobs.length, 1);
  assert.equal(state.companies["ashby:acme"].consecutiveFailures, 1);
});

test("weekly discovery can fail or stop listing a company without losing its ATS", async () => {
  for (const response of [{ status: "error", reason: "HTTP 503", jobs: [] }, { status: "ok", jobs: [] }]) {
    const state = seeded();
    const result = await refreshRegistry(state, () => {}, options({ now: "2026-10-09T00:00:00.000Z", scrapeFirm: async () => response }));
    assert.equal(result.firms.vc.jobs.length, 1);
    assert.equal(Object.keys(state.companies).length, 1);
    if (response.status === "error") assert.equal(state.boards.vc.lastDiscoveryAt, initial);
  }
});

test("failed discovery retries daily, successful discovery waits a week", async () => {
  const state = seeded();
  const failure = { status: "error", reason: "offline", jobs: [] };
  const run = (at, scrape) => refreshRegistry(state, () => {}, options({ now: at, scrapeFirm: scrape, discoveryOnly: true }));
  await run("2026-10-09T00:00:00.000Z", async () => failure);
  assert.equal((await run("2026-10-09T12:00:00.000Z", async () => { throw new Error("should skip"); })).discovery.attempted, 0);
  assert.equal((await run("2026-10-10T00:00:00.000Z", async () => ({ status: "ok", jobs: [] }))).discovery.succeeded, 1);
  assert.equal((await run("2026-10-11T00:00:00.000Z", async () => { throw new Error("should skip"); })).discovery.attempted, 0);
});

test("headcount refreshes monthly with source evidence; missing values do not erase it", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  observeCompany(state, job({ staffCount: 250 }), { now: "2026-10-08T00:00:00.000Z", firmId: "vc", sourceUrl: "https://jobs.vc.test" });
  assert.equal(co.meta.staffCount, 100);
  observeCompany(state, job({ staffCount: 250 }), { now: "2026-11-01T00:00:00.000Z", firmId: "vc", sourceUrl: "https://jobs.vc.test" });
  assert.equal(co.meta.staffCount, 250);
  assert.equal(co.headcount.sourceUrl, "https://jobs.vc.test");
  assert.equal(co.headcount.seeded, false);
  observeCompany(state, job({ staffCount: null }), { now: "2026-12-02T00:00:00.000Z", firmId: "vc" });
  assert.equal(co.meta.staffCount, 250);
  assert.equal(co.headcount.observedAt, "2026-11-01T00:00:00.000Z");
});

test("a portfolio can fill a missing domain without replacing it on later observations", () => {
  const state = emptyState();
  const co = observeCompany(state, job({ domain: null }), { now: initial });
  for (const domain of ["acme.test", "https://WWW.Acme.test/about", "", null, "bad domain"]) {
    assert.equal(observeCompany(state, job({ domain }), { now, firmId: "vc" }), co);
    assert.equal(co.meta.domain, "acme.test");
  }
  assert.equal(co.domainConflicts, undefined);
});

test("a conflicting portfolio domain is recorded once per source for review", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  const source = { firmId: "second", sourceUrl: "https://jobs.second.test", now };
  const listing = job({ domain: "other.test", url: "https://jobs.ashbyhq.com/acme/job-2", stage: "Series A" });
  assert.equal(observeCompany(state, listing, source), co);
  observeCompany(state, { ...listing, domain: "https://www.OTHER.test/jobs" }, source);
  observeCompany(state, listing, { firmId: "third", sourceUrl: "https://jobs.third.test", now });

  assert.equal(co.meta.domain, "acme.test");
  assert.equal(co.key, "ashby:acme");
  assert.equal(co.careersUrl, job().url);
  assert.equal(co.meta.stage, "Series A");
  assert.deepEqual(co.firms, ["vc", "second", "third"]);
  assert.deepEqual(co.domainConflicts, [
    { domain: "other.test", firmId: "second", sourceUrl: source.sourceUrl, observedAt: now },
    { domain: "other.test", firmId: "third", sourceUrl: "https://jobs.third.test", observedAt: now },
  ]);
  const { companySummary } = require("../scripts/companies");
  assert.deepEqual(companySummary(state).domainConflicts, [
    { id: co.id, company: "Acme", key: co.key, domain: "acme.test", observations: co.domainConflicts },
  ]);
});

test("list by name shows IDs even when companies have no conflicts", () => {
  const { companySummary } = require("../scripts/companies");
  const state = seeded(), co = state.companies["ashby:acme"];
  const other = observeCompany(state, job({ domain: "wrong.test", url: "https://wrong.test/jobs" }), { now });
  observeCompany(state, job({ company: "Elsewhere", domain: "elsewhere.test", url: "https://elsewhere.test" }), { now });
  assert.equal(companySummary(state).matches, undefined);
  assert.deepEqual(companySummary(state, "ACME").matches, [
    { id: co.id, company: "Acme", key: co.key, domain: "acme.test" },
    { id: other.id, company: "Acme", key: null, domain: "wrong.test" },
  ]);
});

test("add can correct an unresolved company by id without creating a duplicate", async () => {
  const { companyForAdd, companySummary } = require("../scripts/companies");
  const state = emptyState();
  const co = observeCompany(state, job({ domain: "wrong.test", url: "https://jobs.wrong.test" }), { now: initial, firmId: "vc" });
  co.domainConflicts = [{ domain: "right.test", firmId: "second", observedAt: initial }];
  const [{ id }] = companySummary(state).domainConflicts;
  assert.equal(co.key, null);
  const corrected = companyForAdd(state, "https://jobs.ashbyhq.com/acme", {
    "--id": id, "--website": "https://right.test",
  }, now);
  assert.equal(corrected, co);
  assert.deepEqual(Object.keys(state.companies), [co.id]);
  assert.equal(co.meta.domain, "right.test");
  assert.equal(co.domainConflicts, undefined);
  assert.equal(co.careersUrl, "https://jobs.ashbyhq.com/acme");
  assert.equal(co.key, null);
  // Repeating the correction after a timeout is not a successful board check.
  companyForAdd(state, co.careersUrl, { "--id": id, "--website": "right.test" }, now);
  assert.equal(co.key, null);
  assert.deepEqual(co.firms, ["vc"]);
  const retry = await resolveCareers(structuredClone(co), { read: async (url) => ({ url, html: "" }) });
  assert.equal(retry.candidates[0].slug, "acme");
});

test("a correction saves the supplied careers page without replacing a working board or its jobs", async () => {
  const { companyForAdd } = require("../scripts/companies");
  const state = seeded(), co = state.companies["ashby:acme"];
  const jobs = structuredClone(co.lastJobs), visited = [];
  const url = "https://careers.right.test/openings";
  companyForAdd(state, url, { "--id": co.id, "--website": "right.test" }, now);
  await resolveCareers(co, { read: async (page) => { visited.push(page); return { url: page, html: "" }; } });
  assert.equal(visited[0], url);
  assert.equal(co.key, "ashby:acme");
  assert.deepEqual(co.lastJobs, jobs);
});

test("an explicit correction never selects another company's board or guesses an unknown id", () => {
  const { companyForAdd } = require("../scripts/companies");
  const state = seeded(), co = state.companies["ashby:acme"];
  const other = observeCompany(state, job({ url: "https://jobs.lever.co/other", domain: "other.test" }), { now: initial });
  const before = structuredClone(state);
  const correct = (id) => companyForAdd(state, job().url, { "--id": id, "--website": "right.test" }, now);
  assert.throws(() => correct("missing"), /Unknown company/);
  assert.throws(() => correct(other.id), /already belongs/);
  assert.deepEqual(state, before);
  assert.equal(correct(co.id), co);
  assert.equal(co.meta.domain, "right.test");
  assert.equal(other.meta.domain, "other.test");
});

test("add skips another employer's board on a careers page without confirming or crediting it", async () => {
  const { addCompany } = require("../scripts/companies");
  const state = emptyState(), otherUrl = "https://jobs.lever.co/other";
  const other = observeCompany(state, { company: "Elsewhere", url: otherUrl, domain: "elsewhere.test" }, { now: initial });
  observeCompany(state, { company: "Elsewhere", url: otherUrl, domain: "wrong.test" }, { now: initial, firmId: "vc" });
  const before = structuredClone(other), checked = [];
  const co = await addCompany(state, "https://acme.test/careers", { "--name": "Acme", "--website": "acme.test" }, now, {
    resolve: (target) => resolveCareers(target, { read: async (url) => ({
      url, html: `<a href="${otherUrl}">Partner</a><a href="${job().url}">Jobs</a>`,
    }) }),
    fetchOne: async ({ key }) => { checked.push(key); return { ok: true, jobs: [] }; },
  });
  assert.deepEqual(state.companies[other.id], before);
  assert.deepEqual(checked, ["ashby:acme"]);
  assert.equal(state.companies[co.id].key, "ashby:acme");
  assert.equal(co.meta.domain, "acme.test");
});

test("a verified board correction updates cached portfolio sites without reviving the old board", async () => {
  const { addCompany } = require("../scripts/companies");
  const state = seeded(), co = state.companies["ashby:acme"];
  const site = { website: "acme.test", name: "Acme", firms: ["vc"], key: co.key, careersUrl: job().url, lastSeenAt: initial };
  const otherUrl = "https://jobs.ashbyhq.com/subsidiary";
  const other = observeCompany(state, job({ url: otherUrl }), { now: initial, firmId: "vc" });
  const sibling = { ...site, website: "jobs.acme.test", key: other.key, careersUrl: otherUrl };
  state.portfolio = { firms: {}, sites: { "acme.test": site, "jobs.acme.test": sibling } };
  const url = "https://jobs.lever.co/acme-new";
  const correct = (result) => addCompany(state, url, { "--id": co.id, "--website": "right.test" }, now, {
    resolve: async () => assert.fail("an explicit board does not need discovery"),
    fetchOne: async () => result,
  });
  const jobs = structuredClone(co.lastJobs);
  await correct({ ok: false, reason: "timeout" });
  assert.equal(site.key, "ashby:acme");
  assert.equal(site.careersUrl, job().url);
  assert.deepEqual(co.lastJobs, jobs);
  assert.equal(co.repairError, "timeout");
  await correct({ ok: true, jobs: [] });
  assert.equal(co.key, "lever:acme-new");
  assert.equal(co.repairError, null);
  assert.equal(site.key, co.key);
  assert.equal(site.careersUrl, url);
  assert.equal(site.lastSeenAt, initial);
  assert.equal(sibling.key, "ashby:subsidiary");
  assert.equal(sibling.careersUrl, otherUrl);
  assert.deepEqual(co.boardHistory, [{ key: "ashby:acme", changedAt: now }]);
  const replay = await discoverPortfolios(state, { now, portfolios: {}, resolveLimit: 0 });
  assert.equal(replay.admitted, 0);
  assert.deepEqual(Object.keys(state.companies), [co.id, other.id]);
  assert.equal(co.domainConflicts, undefined);
});

test("scheduled verification clears a manual timeout only for the board that succeeded", async () => {
  const { addCompany } = require("../scripts/companies");
  for (const [url, expected] of [["https://jobs.lever.co/replacement", "timeout"], [job().url, null]]) {
    const state = seeded(), co = state.companies["ashby:acme"];
    await addCompany(state, url, { "--id": co.id, "--website": "acme.test" }, initial, {
      fetchOne: async () => ({ ok: false, reason: "timeout" }),
    });
    assert.equal(co.repairError, "timeout");
    await refreshRegistry(state, () => {}, options());
    assert.equal(co.lastSuccessAt, now);
    assert.equal(co.repairError, expected);
  }
});

test("refreshing one board preserves other failures from the same careers page", async () => {
  const { addCompany } = require("../scripts/companies");
  const state = seeded(), co = state.companies["ashby:acme"];
  const urls = [job().url, "https://jobs.lever.co/replacement"];
  await addCompany(state, "https://acme.test/careers", { "--id": co.id, "--website": "acme.test" }, initial, {
    resolve: async () => ({ candidates: urls.map((url) => ({ ...detectAts(url), url })), errors: ["page unavailable"] }),
    fetchOne: async ({ key }) => ({ ok: false, reason: key === co.key ? "timeout" : "not found" }),
  });
  assert.equal(co.repairError, "page unavailable; timeout; not found");
  const saved = JSON.parse(JSON.stringify(state));
  await refreshRegistry(saved, () => {}, options());
  assert.equal(saved.companies[co.id].repairError, "page unavailable; not found");
});

test("a company subdomain agrees, but a lookalike suffix does not", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  co.careersUrl = null;
  observeCompany(state, job({ domain: "https://Careers.Acme.test/jobs" }), { now, firmId: "vc" });
  assert.equal(co.domainConflicts, undefined);
  assert.equal(co.meta.domain, "acme.test");
  assert.equal(co.careersUrl, job().url);
  observeCompany(state, job({ domain: "notacme.test" }), { now, firmId: "vc" });
  assert.deepEqual(co.domainConflicts.map((c) => c.domain), ["notacme.test"]);
});

test("correcting a website drops its subdomains but keeps external board URLs", () => {
  const co = seeded().companies["ashby:acme"];
  co.careersUrl = "https://jobs.eu.acme.test/openings";
  confirmDomain(co, "right.test");
  assert.equal(co.careersUrl, null);
  co.careersUrl = job().url;
  confirmDomain(co, "company.test");
  assert.equal(co.careersUrl, job().url);
});

test("a maintainer's website replaces a wrong domain and settles its conflicts", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  co.careersUrl = "https://acme.test/careers";
  observeCompany(state, job({ domain: "right.test" }), { now, firmId: "second" });
  assert.equal(co.domainConflicts.length, 1);
  confirmDomain(co, "https://www.right.test/about");
  assert.equal(co.meta.domain, "right.test");
  assert.equal(co.domainConflicts, undefined);
  assert.equal(co.careersUrl, null, "a careers page on the wrong site goes with it");
  assert.equal(co.key, "ashby:acme");
  assert.throws(() => confirmDomain(co, "not a website"), /Not a website/);
  assert.equal(co.meta.domain, "right.test");

  co.careersUrl = job().url;
  confirmDomain(co, "right.test");
  assert.equal(co.careersUrl, job().url, "confirming the same site keeps the careers page");
});

test("a conflicting listing cannot replace the logo", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  observeCompany(state, job({ logo: "https://acme.test/logo.png" }), { now, firmId: "vc" });
  observeCompany(state, job({ domain: "other.test", logo: "https://other.test/logo.png" }), { now, firmId: "second" });
  assert.equal(co.meta.logo, "https://acme.test/logo.png");
});

test("a portfolio website that disagrees is recorded even when its investor is already credited", async () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  state.portfolio = { firms: {}, sites: { "other.test": { website: "other.test", name: "Acme", firms: ["vc"],
    key: co.key, careersUrl: "https://jobs.ashbyhq.com/acme", lastSeenAt: initial } } };
  const run = () => discoverPortfolios(state, { now, portfolios: { vc: { portfolio: "https://www.vc.test/portfolio" } },
    extractPortfolio: async () => [] });
  await run(); await run();
  assert.equal(co.meta.domain, "acme.test");
  assert.equal(co.lastSeenAt, initial);
  assert.deepEqual(co.domainConflicts, [
    { domain: "other.test", firmId: "vc", sourceUrl: "https://vc.test", observedAt: initial },
  ]);
});

test("cached listings stay settled until a fresh disagreement appears", async () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  const site = (website) => ({ website, name: "Acme", firms: ["vc"], key: co.key,
    careersUrl: job().url, lastSeenAt: initial });
  state.portfolio = { firms: {}, sites: {
    "jobs.acme.test": site("jobs.acme.test"), "other.test": site("other.test"),
  } };
  const run = (listings) => discoverPortfolios(state, { now, forceDiscovery: true,
    portfolios: { vc: { portfolio: "https://vc.test/portfolio" } }, extractPortfolio: async () => listings });
  await run([]);
  assert.deepEqual(co.domainConflicts.map((c) => c.domain), ["other.test"]);
  confirmDomain(co, "acme.test", initial);
  await run([]);
  assert.equal(co.domainConflicts, undefined);
  // A new listing by one investor doesn't renew another investor's old evidence.
  co.firms.push("second");
  state.portfolio.sites["other.test"].firms.push("second");
  await run([{ website: "other.test", name: "Acme" }]);
  await run([]);
  assert.deepEqual(co.domainConflicts, [
    { domain: "other.test", firmId: "vc", sourceUrl: "https://vc.test", observedAt: now },
  ]);
});

test("repair can start at a saved careers subdomain after a disagreement", async () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  co.careersUrl = "https://jobs.acme.test/careers";
  co.consecutiveFailures = 2;
  observeCompany(state, job({ domain: "other.test" }), { now, firmId: "vc" });
  let start;
  await refreshRegistry(state, () => {}, options({
    fetchAll: async () => new Map([[co.key, { ok: false, reason: "404" }]]),
    resolveCareers: async (target) => { start = target.careersUrl; return { candidates: [] }; },
  }));
  assert.equal(start, "https://jobs.acme.test/careers");
});

test("a conflicting listing cannot supply a missing careers URL", () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  co.careersUrl = null;
  observeCompany(state, job({ domain: "other.test" }), { now, firmId: "vc" });
  assert.equal(co.careersUrl, null);
});

test("repeated ATS failures never send repair to a conflicting portfolio domain", async () => {
  const state = seeded(), co = state.companies["ashby:acme"];
  co.consecutiveFailures = 2;
  // A previously saved careers URL can point at the same unconfirmed site.
  co.careersUrl = "https://jobs.other.test/careers";
  const visited = [], checked = [];
  const result = await refreshRegistry(state, () => {}, options({
    forceDiscovery: true,
    scrapeFirm: async () => ({ status: "ok", jobs: [job({ domain: "other.test", source: "board" })] }),
    fetchAll: async () => new Map([[co.key, { ok: false, reason: "404" }]]),
    resolveCareers: (company) => resolveCareers(company, { read: async (url) => {
      visited.push(url);
      return { url, html: url === "https://acme.test" ? "" : '<a href="https://jobs.lever.co/other">Jobs</a>' };
    } }),
    fetchCompany: async ({ key }) => { checked.push(key); return { ok: true, jobs: [] }; },
  }));
  assert.deepEqual(visited, ["https://acme.test"]);
  assert.deepEqual(checked, []);
  assert.equal(result.repair.attempted, 1);
  assert.equal(result.repair.resolved, 0);
  assert.equal(co.key, "ashby:acme");
  assert.equal(co.lastJobs.length, 1);
  assert.equal(result.firms.vc.jobs[0].domainConflicts, undefined);
});

test("an undisputed company can still use its external careers page on admission", async () => {
  const url = "https://careers.example.test/acme";
  let start;
  await refreshRegistry(emptyState(), () => {}, options({
    scrapeFirm: async () => ({ status: "ok", jobs: [job({ url, source: "board" })] }),
    resolveCareers: async (co) => { start = co.careersUrl; return { candidates: [] }; },
  }));
  assert.equal(start, url);
});

test("repair starts on the third failure, validates a replacement and retains history", async () => {
  const state = seeded();
  const co = state.companies["ashby:acme"];
  co.consecutiveFailures = 2;
  co.careersUrl = "https://acme.test/careers";
  const site = { website: "acme.test", name: "Acme", firms: ["vc"], key: co.key, careersUrl: job().url };
  state.portfolio = { firms: {}, sites: { "acme.test": site } };
  observeCompany(state, job({ domain: "other.test" }), { now, firmId: "vc" });
  let checked;
  await refreshRegistry(state, () => {}, options({
    fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "404" }]]),
    resolveCareers: (target) => resolveCareers(target, { read: async (url) => ({
      url, html: url === co.careersUrl ? '<a href="https://boards.greenhouse.io/acme-new">Jobs</a>' : "",
    }) }),
    fetchCompany: async (entry) => { checked = entry.key; return { ok: true, jobs: [] }; },
  }));
  assert.equal(checked, "greenhouse:acme-new");
  assert.equal(co.key, checked);
  assert.equal(co.lastJobs.length, 0);
  assert.equal(co.consecutiveFailures, 0);
  assert.equal(co.boardHistory[0].key, "ashby:acme");
  assert.equal(site.key, checked);
  assert.equal(site.careersUrl, co.careersUrl);
});

test("failed replacement cannot overwrite jobs and repair has a weekly cooldown", async () => {
  const state = seeded();
  state.companies["ashby:acme"].consecutiveFailures = 2;
  let repairs = 0;
  const opt = options({
    fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "offline" }]]),
    resolveCareers: async () => { repairs++; return { candidates: [{ ats: "lever", slug: "wrong", url: "https://jobs.lever.co/wrong" }], errors: [] }; },
    fetchCompany: async () => ({ ok: false, reason: "404", jobs: [] }),
  });
  await refreshRegistry(state, () => {}, opt);
  await refreshRegistry(state, () => {}, { ...opt, now: "2026-10-03T00:00:00.000Z" });
  assert.equal(repairs, 1);
  assert.equal(state.companies["ashby:acme"].key, "ashby:acme");
  assert.equal(state.companies["ashby:acme"].lastJobs.length, 1);
});

test("manual companies appear without inventing an investor, and are classified", async () => {
  const state = emptyState();
  observeCompany(state, job(), { now: initial, sourceUrl: "https://acme.test" });
  const result = await refreshRegistry(state, () => {}, options({ boards: {}, jobsOnly: true }));
  assert.equal(result.directJobs.length, 1);
  assert.deepEqual(mergeJobs(result)[0].firms, []);
  const cache = { [contentHash(result.directJobs[0], result.directJobs[0].description)]: { field: "cs", fieldConfidence: 1, level: "early", levelConfidence: 1, rubric: RUBRIC_VERSION } };
  await labelJobs(result, cache);
  assert.equal(result.directJobs[0].career, "early");
});

test("unresolved company survives empty discovery and duplicate portfolio references merge", async () => {
  const state = emptyState();
  const unknown = job({ url: "https://acme.test/careers/1", domain: null, source: "board" });
  observeCompany(state, unknown, { now: initial, firmId: "vc" });
  observeCompany(state, unknown, { now: initial, firmId: "second" });
  assert.equal(Object.keys(state.companies).length, 1);
  const result = await refreshRegistry(state, () => {}, options({ forceDiscovery: true, scrapeFirm: async () => ({ status: "ok", jobs: [] }) }));
  assert.equal(Object.keys(state.companies).length, 1);
  assert.equal(result.firms.vc.jobs.length, 0);
});

test("seed-only first run with every ATS failing refuses an empty publication", async () => {
  const state = emptyState();
  observeCompany(state, job(), { now: initial });
  await assert.rejects(refreshRegistry(state, () => {}, options({ boards: {}, jobsOnly: true, fetchAll: async () => new Map() })), /refusing an empty refresh/);
});

test("careers discovery follows actual links and finds embedded ATS boards", async () => {
  const pages = {
    "https://acme.test": '<a href="/careers">Careers</a><a href="https://other.test/careers">Other</a>',
    "https://acme.test/careers": '<iframe src="https://boards.greenhouse.io/embed/job_board?for=acme&amp;foo=1"></iframe>',
  };
  const seen = [];
  const result = await resolveCareers({ meta: { domain: "acme.test" } }, { read: async (url) => {
    seen.push(url); assert.ok(url in pages);
    return { url, html: pages[url] };
  } });
  assert.deepEqual(result.candidates.map((c) => [c.ats, c.slug]), [["greenhouse", "acme"]]);
  assert.equal(seen.length, 2);
  assert.equal(detectAts("https://notashbyhq.com/acme"), null);
  assert.equal(privateAddress("127.0.0.1"), true);
  assert.equal(privateAddress("169.254.169.254"), true);
  assert.equal(privateAddress("::ffff:127.0.0.1"), true);
  assert.equal(privateAddress("8.8.8.8"), false);
});

test("real ATS adapters reject malformed payloads and omit unlisted Ashby jobs", async () => {
  const original = global.fetch;
  try {
    global.fetch = async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 200 });
    for (const ats of ["ashby", "greenhouse", "lever"]) {
      const result = await fetchCompany({ ats, slug: "acme", company: "Acme", meta: {} });
      assert.equal(result.ok, false);
      assert.match(result.reason, /invalid .* response/);
    }
    global.fetch = async () => new Response(JSON.stringify({ jobs: [{ title: "Software Engineer", location: "Remote", isListed: false }] }));
    assert.deepEqual((await fetchCompany({ ats: "ashby", slug: "acme", company: "Acme", meta: {} })).jobs, []);
  } finally { global.fetch = original; }
});

test("disk restart preserves companies and jobs, adds new seed entries, and rejects corrupt state", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "company-registry-"));
  try {
    const file = path.join(dir, "state.json"), seedFile = path.join(dir, "seed.json");
    const state = seeded();
    await atomicJson(file, state);
    const extra = emptyState();
    observeCompany(extra, job({ company: "Extra", domain: "extra.test", url: "https://jobs.lever.co/extra" }), { now });
    await atomicJson(seedFile, { companies: Object.values(extra.companies) });
    const restored = await loadState(file, { seedFile });
    assert.equal(restored.companies["ashby:acme"].lastJobs[0].description, "A complete description");
    assert.equal(Object.keys(restored.companies).length, 2);
    await assert.rejects(withStateLock(file, () => withStateLock(file, () => {})), /Another registry operation/);
    await fs.writeFile(file, "invalid json");
    await assert.rejects(loadState(file, { seedFile }), SyntaxError);
    await atomicJson(file, { version: 999 });
    await assert.rejects(loadState(file, { seedFile }), /Invalid scraper state/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("migration retains multiple cities for one posting and prefers the direct ATS copy", () => {
  const state = emptyState();
  seedResults(state, { scrapedAt: initial, firms: {
    first: { status: "ok", jobs: [job({ source: "board", job_id: "vc-id" }), job({ city: "New York" })] },
    second: { status: "ok", jobs: [job()] },
  } });
  const jobs = state.companies["ashby:acme"].lastJobs;
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map(j => j.job_id), ["j1", "j1"]);
  assert.deepEqual(jobs.map(j => j.city), ["Remote", "New York"]);
});

test("a newly discovered ATS failure keeps its fresh VC fallback and compensation survives ATS refresh", async () => {
  const state = emptyState();
  const result = await refreshRegistry(state, () => {}, options({
    scrapeFirm: async () => ({ status: "ok", jobs: [job({ source: "board", salaryMin: 100000, salaryMax: 150000, salary: "$100k–150k" })] }),
    fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "timeout" }]]),
  }));
  assert.equal(result.firms.vc.jobs[0].description, "A complete description");
  const next = await refreshRegistry(state, () => {}, options({ jobsOnly: true }));
  assert.equal(next.firms.vc.jobs[0].salaryMin, 100000);
});

test("a replacement posting cannot inherit pay by title and city, and explicit pay wins", () => {
  const old = job({ salaryMin: 180000, salaryMax: 210000, salary: "USD 180,000–210,000 / year" });
  const co = { lastJobs: [old] };
  const cad = "CAD 100,000–120,000 / year";
  recordSuccess(co, { jobs: [
    job({ job_id: "j2", salary: null }), job({ salary: cad, salaryMin: null }),
    job({ title: "Renamed Engineer" }),
  ] }, now);
  assert.equal(co.lastJobs[0].salary, null);
  assert.equal(co.lastJobs[1].salary, cad);
  assert.equal(co.lastJobs[1].salaryMin, null);
  assert.equal(co.lastJobs[2].salary, old.salary);
});

test("a stable ATS id can recover board pay through the same posting URL and location", () => {
  const url = "https://acme.recruitee.com/o/backend-engineer";
  const board = job({ url, source: "board", job_id: "acme_vc_2ada4e13", salaryMin: 180000 });
  const incoming = job({ url, job_id: "acme_recruitee_123" });
  const co = { lastJobs: [board] };
  recordSuccess(co, { jobs: [incoming, { ...incoming, city: "Austin" }, { ...incoming, url: url + "-ii" }] }, now);
  assert.deepEqual(co.lastJobs.map((j) => j.salaryMin), [180000, undefined, undefined]);
});

test("a paid board copy cannot bridge a reused URL with conflicting saved ATS ids", () => {
  const url = "https://acme.recruitee.com/o/backend-engineer";
  const board = job({ url, job_id: "acme_vc_1234", salaryMin: 180000 });
  const old = job({ url, job_id: "acme_recruitee_1" });
  const replacement = job({ url, job_id: "acme_recruitee_2" });
  const co = { lastJobs: [board, old] };
  recordSuccess(co, { jobs: [replacement] }, now);
  assert.equal(co.lastJobs[0].salaryMin, undefined);
  recordSuccess(co, { jobs: [replacement] }, now, [board, ...co.lastJobs]);
  assert.equal(co.lastJobs[0].salaryMin, undefined, "a later refresh still rejects the stale board salary");
});

test("discovery snapshots retain Indian pay across a later ATS refresh, including older snapshots", async () => {
  const state = seeded();
  const opening = job({ job_id: "acme_ashby_2", url: "https://jobs.ashbyhq.com/acme/2", city: "Bengaluru", country: "IN" });
  const board = { ...opening, source: "board", salary: "INR 5,600,000 / year", salaryMin: 5600000 };
  await refreshRegistry(state, () => {}, options({
    discoveryOnly: true, forceDiscovery: true, scrapeFirm: async () => ({ status: "ok", jobs: [board] }),
  }));
  assert.equal(state.boards.vc.jobs[0].country, "IN");
  for (const legacy of [false, true]) {
    const restored = JSON.parse(JSON.stringify(state));
    if (legacy) delete restored.boards.vc.jobs[0].country;
    const result = await refreshRegistry(restored, () => {}, options({
      jobsOnly: true, fetchAll: async () => new Map([["ashby:acme", { ok: true, jobs: [opening] }]]),
    }));
    assert.equal(result.firms.vc.jobs[0].salaryMin, 5600000);
  }
});

test("concurrent repairs can publish a hiring board for only one employer", async () => {
  const state = emptyState();
  for (const company of ["Acme", "Second"]) {
    const domain = company.toLowerCase() + ".test";
    observeCompany(state, job({ company, domain, url: `https://${domain}/careers` }), { now: initial });
  }
  const candidate = { ats: "lever", slug: "acme", url: "https://jobs.lever.co/acme" };
  let started = 0, release;
  const bothFetching = new Promise((resolve) => { release = resolve; });
  const result = await refreshRegistry(state, () => {}, options({
    jobsOnly: true, resolveCareers: async () => ({ candidates: [candidate] }),
    fetchCompany: async () => {
      if (++started === 2) release();
      await bothFetching;
      return { ok: true, jobs: [job({ url: candidate.url + "/1" })] };
    },
  }));
  assert.equal(result.repair.resolved, 1);
  assert.match(result.repair.errors[0].reason, /already belongs/);
  assert.equal(Object.values(state.companies).filter((co) => co.key === "lever:acme").length, 1);
  assert.equal(result.directJobs.length, 1);
});

test("fallback roles retain the dates of the boards that actually listed them", async () => {
  const state = emptyState();
  const old = job({ url: "https://acme.test/1", source: "board" });
  const repeated = { ...old, job_id: "j2", title: "Frontend Engineer", url: "https://acme.test/2" };
  for (const firmId of ["vc", "second"]) observeCompany(state, old, { now: initial, firmId });
  state.boards.vc = { jobs: [old, repeated], lastSuccessAt: initial, lastError: "timeout" };
  state.boards.second = { jobs: [repeated], lastSuccessAt: now };
  const result = await refreshRegistry(state, () => {}, options({ jobsOnly: true, repairLimit: 0 }));
  const byId = new Map(result.firms.vc.jobs.map((j) => [j.job_id, j]));
  assert.equal(byId.get("j1").lastVerifiedAt, initial);
  assert.equal(byId.get("j1").stale, true);
  assert.equal(byId.get("j2").lastVerifiedAt, now);
  assert.equal(byId.get("j2").stale, false);
});

test("restoring a seed connects an unresolved company and preserves its saved observations", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "registry-seed-upgrade-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "state.json"), seedFile = path.join(dir, "seed.json");
  const state = emptyState();
  const co = observeCompany(state, job({ url: "https://acme.test/jobs" }), { now: initial });
  co.lastJobs = [job()];
  co.lastSuccessAt = initial;
  await atomicJson(file, state);
  observeCompany(state, job(), { now, firmId: "vc" });
  await atomicJson(seedFile, seedPayload(state));
  const restored = (await loadState(file, { seedFile })).companies[co.id];
  assert.deepEqual([restored.key, restored.ats, restored.slug], ["ashby:acme", "ashby", "acme"]);
  assert.deepEqual(restored.firms, ["vc"]);
  assert.deepEqual(restored.lastJobs, co.lastJobs);
  assert.equal(restored.lastSuccessAt, initial);
});

test("Lever pay keeps its published units and only annual USD qualifies for the salary filter", async (t) => {
  const { filterJobs, emptyFilters } = await import("../web/src/lib/filters.js");
  const { allJobsPayload } = require("../scraper/pipeline");
  const ranges = [
    { currency: "CAD", interval: "per-year" }, { currency: "USD", interval: "per-year" },
    { currency: "USD", interval: "per-month" },
  ];
  t.mock.method(global, "fetch", async () => Response.json(ranges.map((range, i) => ({
    id: String(i), text: "Backend Engineer", categories: { location: "San Francisco, CA" },
    salaryRange: { ...range, min: 180000, max: 220000 },
  }))));
  const { jobs } = await fetchCompany({ ats: "lever", slug: "acme", company: "Acme", meta: {} });
  const qualify = (rows) => filterJobs(rows, { ...emptyFilters(), salary: "200" }, []);
  assert.deepEqual(qualify(jobs), [jobs[1]]);
  assert.equal(jobs[0].salary, "CAD 180,000–220,000 / year");
  assert.equal(jobs[2].salary, "USD 180,000–220,000 / month");
  const legacy = { ...jobs[0], salaryMin: 180000, salaryMax: 220000 };
  assert.deepEqual(qualify(allJobsPayload({ directJobs: [legacy] }).jobs), []);
});

test("annual rupee pay stays comparable on the India feed only", async (t) => {
  const { allJobsPayload } = require("../scraper/pipeline");
  t.mock.method(global, "fetch", async (url) => {
    assert.equal(new URL(url).searchParams.get("includeCompensation"), "true");
    return Response.json({ jobs: [{
      id: "india-pay", title: "Backend Engineer", location: "San Francisco, CA",
      secondaryLocations: [{ location: "Bengaluru, India" }],
      compensation: { summaryComponents: [{
        compensationType: "Salary", interval: "1 YEAR", currencyCode: "INR", minValue: 5600000, maxValue: 7350000,
      }] },
    }] });
  });
  const { jobs } = await fetchCompany({ ats: "ashby", slug: "acme", company: "Acme", meta: {} });
  const data = { directJobs: jobs };
  const [us] = allJobsPayload(data, null, "US").jobs;
  const [india] = allJobsPayload(data, null, "IN").jobs;
  assert.equal(us.salaryMax, undefined);
  assert.equal(india.salaryMax, 7350000);
  const { compactPay } = await import("../web/src/lib/jobs.js");
  assert.equal(compactPay(india), "₹56–73.5 LPA");
});

test("repair can consolidate a new board already discovered for the same employer", async () => {
  const state = seeded();
  const url = "https://jobs.lever.co/acme-new/j1";
  observeCompany(state, job({ url }), { now, firmId: "vc" });
  observeCompany(state, job({ url, domain: "other.test" }), { now, firmId: "second" });
  state.companies["ashby:acme"].consecutiveFailures = 2;
  await refreshRegistry(state, () => {}, options({
    fetchAll: async () => new Map([["ashby:acme", { ok: false, reason: "404" }], ["lever:acme-new", { ok: true, jobs: [] }]]),
    resolveCareers: async () => ({ candidates: [{ ats: "lever", slug: "acme-new", url: "https://jobs.lever.co/acme-new" }], errors: [] }),
    fetchCompany: async () => ({ ok: true, jobs: [] }),
  }));
  assert.equal(Object.keys(state.companies).length, 1);
  const co = state.companies["ashby:acme"];
  assert.equal(co.key, "lever:acme-new");
  assert.deepEqual(co.domainConflicts, [{ domain: "other.test", firmId: "second", sourceUrl: null, observedAt: now }]);
});

test("durable storage round-trips state, retains a previous snapshot, and never resets on denied/corrupt reads", async () => {
  const { syncState } = require("../scripts/scraper-state");
  const syncFs = require("node:fs");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "registry-storage-"));
  const file = path.join(dir, "state.json"), objects = new Map();
  const current = "s3://test/_scraper/state.json.gz", previous = "s3://test/_scraper/previous.json.gz";
  const run = (args) => {
    if (args[0] === "s3api") return objects.has(current);
    const [, , from, to] = args;
    if (from.startsWith("s3://")) syncFs.writeFileSync(to, objects.get(from));
    else objects.set(to, syncFs.readFileSync(from));
    return true;
  };
  try {
    await atomicJson(file, seeded());
    await syncState("save", { file, bucket: "test", run });
    const first = objects.get(current);
    await fs.rm(file);
    await syncState("restore", { file, bucket: "test", run });
    assert.equal((await loadState(file, { seedFile: path.join(dir, "none") })).companies["ashby:acme"].lastJobs.length, 1);
    await syncState("save", { file, bucket: "test", run });
    assert.deepEqual(objects.get(previous), first);
    await assert.rejects(syncState("restore", { file, bucket: "test", run: () => { throw new Error("AccessDenied"); } }), /AccessDenied/);
    objects.set(current, Buffer.from("corrupt"));
    await assert.rejects(syncState("restore", { file, bucket: "test", run }));
    assert.equal((await loadState(file, { seedFile: path.join(dir, "none") })).companies["ashby:acme"].lastJobs.length, 1);
    const workflow = await fs.readFile(path.join(__dirname, "../.github/workflows/deploy.yml"), "utf8");
    assert.match(workflow, /--exclude "_scraper\/\*"/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test("discovery retains parallel platform lanes and deterministic company naming", async () => {
  const state = emptyState();
  let running = 0, peak = 0;
  await refreshRegistry(state, () => {}, options({
    boards: { first: { platform: "consider", host: "first.test" }, second: { platform: "consider", host: "second.test" }, yc: { platform: "yc", host: "yc.test" } },
    discoveryOnly: true,
    scrapeFirm: async (id) => {
      running++; peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, id === "first" ? 10 : 1));
      running--;
      return { status: "ok", jobs: [job({ company: id === "first" ? "Canonical" : "Alias" })] };
    },
  }));
  assert.ok(peak > 1);
  assert.equal(state.companies["ashby:acme"].company, "Canonical");
  assert.deepEqual(state.companies["ashby:acme"].firms, ["first", "second", "yc"]);
});

test("conditional refresh verifies saved rows, handles failures, then accepts a changed or empty board", async (t) => {
  const state = seeded();
  const co = state.companies["ashby:acme"];
  const posting = { id: "job-1", title: "Software Engineer", location: "San Francisco, CA", descriptionPlain: "Original description" };
  let response, tag;
  t.mock.method(global, "fetch", async (_url, init) => {
    tag = init.headers["if-none-match"];
    return response.clone();
  });
  const run = (date) => refreshRegistry(state, () => {}, options({ jobsOnly: true, now: date, fetchAll: undefined }));
  response = Response.json({ jobs: [posting] }, { headers: { etag: '"v1"' } });
  await run(now);
  assert.equal(tag, undefined);
  const snapshot = structuredClone(co.lastJobs);
  assert.equal(snapshot.length, 1);

  response = new Response(null, { status: 404 });
  const failed = await run("2026-10-03");
  assert.equal(tag, '"v1"');
  assert.equal(failed.firms.vc.jobs[0].stale, true);
  assert.equal(co.lastSuccessAt, now);

  const { addCompany } = require("../scripts/companies");
  await addCompany(state, job().url, {}, "2026-10-03", {
    fetchOne: async () => ({ ok: false, reason: "timeout" }),
  });
  assert.equal(co.repairError, "timeout");
  response = new Response(null, { status: 304 });
  const verified = await run("2026-10-04");
  assert.equal(co.repairError, null);
  assert.equal(tag, '"v1"');
  assert.equal(verified.enrichment.unchanged, 1);
  assert.equal(verified.firms.vc.jobs[0].stale, false);
  assert.equal(co.lastSuccessAt, "2026-10-04");
  assert.deepEqual(co.lastJobs, snapshot);
  assert.equal(co.atsCache.fetchedAt, now);

  response = Response.json({ jobs: [] }, { headers: { etag: '"v2"' } });
  const changed = await run("2026-10-05");
  assert.equal(tag, '"v1"');
  assert.equal(changed.enrichment.unchanged, 0);
  assert.deepEqual(co.lastJobs, []);
  assert.equal(co.atsCache.etag, '"v2"');

  response = new Response(null, { status: 304 });
  const empty = await run("2026-10-06");
  assert.equal(tag, '"v2"');
  assert.equal(empty.enrichment.unchanged, 1);
  assert.deepEqual(co.lastJobs, []);
});

test("full downloads follow a week, board or parser changes, or a change in the countries listed", async (t) => {
  let tag;
  t.mock.method(global, "fetch", async (_url, init) => {
    tag = init.headers["if-none-match"];
    return Response.json({ jobs: [] }, { headers: { etag: '"same"' } });
  });
  const state = seeded();
  const run = (snapshot, opts = {}) => refreshRegistry(snapshot, () => {}, options({ jobsOnly: true, fetchAll: undefined, ...opts }));
  await run(state);
  for (const change of [
    (_co, opts) => { opts.now = "2026-10-09T00:00:00.000Z"; },
    (co) => { co.atsCache.version = "old-parser"; },
    (co) => { co.key = "ashby:new"; co.slug = "new"; },
    (_co, opts) => { opts.boards = { vc: { ...boards.vc, countries: ["IN"] } }; },
  ]) {
    const copy = structuredClone(state), opts = {};
    change(copy.companies["ashby:acme"], opts);
    await run(copy, opts);
    assert.equal(tag, undefined);
  }
});

test("redeployment refetches listings if a rollback rewrote the saved board snapshot", async (t) => {
  const posting = { id: "job-1", title: "Software Engineer", location: "San Francisco, CA" };
  const etag = '"board-v1"';
  let sentTag;
  t.mock.method(global, "fetch", async (_url, init) => {
    sentTag = init.headers["if-none-match"];
    if (sentTag === etag) return new Response(null, { status: 304 });
    return Response.json({ jobs: [posting] }, { headers: { etag } });
  });
  const refresh = (state, date) => refreshRegistry(state, () => {}, options({ now: date, jobsOnly: true, fetchAll: undefined }));
  const original = seeded();
  await refresh(original, now);
  const expected = original.companies["ashby:acme"];
  assert.equal(expected.lastJobs.length, 1);

  for (const rewrite of [
    (co) => { co.lastJobs[0].title = "Listing written by the older scraper"; },
    (co) => { co.locationMix.IN += 1; },
    (co) => { delete co.atsCache.snapshotHash; },
  ]) {
    const state = JSON.parse(JSON.stringify(original));
    const co = state.companies["ashby:acme"];
    rewrite(co);
    const repaired = await refresh(state, "2026-10-03");
    assert.equal(sentTag, undefined, "the first run after redeployment must download the feed");
    assert.equal(repaired.enrichment.unchanged, 0);
    assert.deepEqual(co.lastJobs, expected.lastJobs);
    assert.deepEqual(co.locationMix, expected.locationMix);
    const verified = await refresh(state, "2026-10-04");
    assert.equal(sentTag, etag);
    assert.equal(verified.enrichment.unchanged, 1);
  }
});

test("a 304 without a saved validator cannot verify a board", async (t) => {
  t.mock.method(global, "fetch", async () => new Response(null, { status: 304 }));
  const result = await fetchCompany({ ats: "greenhouse", slug: "acme", company: "Acme", meta: {} });
  assert.equal(result.ok, false);
});
