const test = require("node:test");
const assert = require("node:assert/strict");

test("the US and India pages load complete lists directly", async (t) => {
  const { loadJobs } = await import("../web/src/lib/jobs.js");
  const paths = [];
  t.mock.method(global, "fetch", async (path) => {
    paths.push(path);
    return Response.json({ jobs: [{ job_id: path }] });
  });
  assert.deepEqual(await loadJobs(), [{ job_id: "api/all-jobs.json" }]);
  assert.deepEqual(await loadJobs("api/in/all-jobs.json"), [{ job_id: "api/in/all-jobs.json" }]);
  assert.deepEqual(paths, ["api/all-jobs.json", "api/in/all-jobs.json"]);
});

test("posting age and date filters use local calendar days across DST", async (t) => {
  const { relativeDate } = await import("../web/src/lib/jobs.js");
  const { emptyFilters, filterJobs } = await import("../web/src/lib/filters.js");
  const originalZone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });
  const clock = t.mock.method(Date, "now", () => Date.parse("2026-03-09T12:00:00-07:00"));
  assert.equal(relativeDate("2026-03-08T23:45:00-07:00"), "1 day ago");
  const dates = ["2026-03-02", "2026-03-03"].map((day) => ({ posted: day + "T12:00:00-08:00" }));
  assert.deepEqual(filterJobs(dates, { ...emptyFilters(), range: "7" }, []), [dates[1]]);
  clock.mock.mockImplementation(() => Date.parse("2026-11-02T12:00:00-08:00"));
  assert.equal(relativeDate("2026-11-01T00:30:00-07:00"), "1 day ago");
});
