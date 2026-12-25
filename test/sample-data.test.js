// The sample data (scripts/sample-data.js) is what contributors see without a live
// scrape, so it has to keep the shape the pipeline reads and keep covering the cases the
// pages handle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { sampleData } = require("../scripts/sample-data");
const { allJobsPayload, resultsPayload, firmPayload } = require("../scraper/pipeline");
const { BOARDS } = require("../scraper/boards");
const { INDIA_PORTFOLIOS } = require("../scraper/india");

const NOW = Date.parse("2026-12-25T12:00:00Z");
const { results, descriptions } = sampleData(NOW);
const described = new Set(Object.keys(descriptions));
const us = allJobsPayload(results, described);
const india = allJobsPayload(results, described, "IN");
const rows = [...Object.values(results.firms).flatMap((f) => f.jobs), ...results.directJobs];
const company = (payload, job) => payload.companies[job.c];

test("the same date gives the same data", () => {
  assert.deepEqual(sampleData(NOW), { results, descriptions });
});

test("dates count back from the given time", () => {
  for (const j of rows) {
    const t = Date.parse(j.posted);
    assert.ok(t <= NOW && t > NOW - 90 * 86400000, `${j.job_id} posted ${j.posted}`);
  }
  assert.ok(rows.some((j) => NOW - Date.parse(j.posted) < 7 * 86400000), "some roles from the last week");
});

test("both lists have roles, from companies under .example", () => {
  assert.ok(us.jobs.length >= 100, `US roles: ${us.jobs.length}`);
  assert.ok(india.jobs.length >= 50, `India roles: ${india.jobs.length}`);
  for (const j of rows) {
    assert.match(j.domain, /\.example$/);
    assert.match(new URL(j.url).hostname, /\.example$/);
  }
});

test("job ids are unique per list and descriptions belong to real rows", () => {
  for (const payload of [us, india]) {
    const ids = payload.jobs.map((j) => j.job_id);
    assert.equal(new Set(ids).size, ids.length);
  }
  const all = new Set(rows.map((j) => j.job_id));
  for (const id of described) assert.ok(all.has(id), id);
});

test("every investor id is one the site knows", () => {
  for (const id of Object.keys(results.firms)) assert.ok(BOARDS[id] || INDIA_PORTFOLIOS[id], id);
});

test("covers the cases the pages handle", () => {
  const usNames = new Set(us.jobs.map((j) => company(us, j).n));
  const both = india.jobs.filter((j) => usNames.has(company(india, j).n) && us.jobs.some((k) => k.title === j.title && company(us, k).n === company(india, j).n));
  assert.ok(both.length, "a role open in both countries");
  assert.ok(us.jobs.some((j) => (j.firms || []).length > 1), "a company with several investors");
  assert.ok(us.jobs.some((j) => !(j.firms || []).length), "a company added by URL, with no investor");
  assert.ok(us.jobs.some((j) => j.stale), "a stale role");
  assert.ok(us.jobs.some((j) => !j.described), "a role with no description");
  assert.ok(us.jobs.some((j) => j.salaryMin), "filterable US pay");
  assert.ok(us.jobs.some((j) => j.salary && !j.salaryMin), "pay shown but not filterable (hourly)");
  assert.ok(india.jobs.some((j) => /^INR /.test(j.salary || "")), "Indian pay in rupees");
  assert.ok(india.jobs.every((j) => !/^USD /.test(j.salary || "")), "no dollar pay on the India list");
  assert.ok(us.jobs.some((j) => j.city === "Remote") && india.jobs.some((j) => j.city === "Remote (India)"), "remote in both lists");
  assert.ok(india.jobs.some((j) => j.city === "Other India"), "an Indian city outside the eight");
  assert.deepEqual(new Set(india.companies.map((c) => c.hq)), new Set(["US", "IN", "other"]), "every Company HQ value");
  for (const level of ["junior", "mid", "senior", "staff", "manager"]) assert.ok(us.jobs.some((j) => j.seniority === level), level);
  for (const stage of ["early", "experienced", "unclear"]) assert.ok(us.jobs.some((j) => j.career === stage), stage);
  for (const s of ["yes", "no", "unknown"]) assert.ok(rows.some((j) => j.sponsorship === s), `sponsorship ${s}`);
  assert.equal(resultsPayload(results).firms.wing.status, "error", "a board that failed");
  assert.ok(firmPayload(results, "sequoia-capital", described).jobs.length, "an investor page with roles");
});

test("sample-data.js writes files that build.js reads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "find-jobs-sample-"));
  try {
    execFileSync(process.execPath, [path.join(__dirname, "../scripts/sample-data.js"), dir], { stdio: "pipe" });
    const written = JSON.parse(fs.readFileSync(path.join(dir, "results.json"), "utf8"));
    assert.ok(written.sample);
    assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "descriptions.json"), "utf8"))).length);
    // A second run without --force refuses to replace them.
    assert.throws(() => execFileSync(process.execPath, [path.join(__dirname, "../scripts/sample-data.js"), dir], { stdio: "pipe" }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
