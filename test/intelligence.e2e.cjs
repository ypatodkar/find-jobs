// Run against the production frontend build. Intercept every browser request.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../web/dist");
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2" };
const company = { id: "fixture:studio", name: "Fixture Studio", domain: "fixture.example" };
const budgets = { exa: 10, openai: 5, jev: 5, run: 10 };
const roles = ["CTO", "Engineering Managers"];
const profile = {
  id: "p1",
  name: "Mira Sample",
  title: "CTO",
  seniority: "executive",
  relevance: "yes",
  location: "Berlin",
  linkedin: "https://www.linkedin.com/in/mira-fixture",
  evidence: [],
};
async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      let admin = false,
        people = [],
        runs = [],
        paid = 0,
        reads = 0;
      let finishStep;
      const heldStep = new Promise((resolve) => {
        finishStep = resolve;
      });
      const rejected = {
        id: "rejected-one",
        name: "Ari Fixture",
        title: "Staff Engineer",
        companyId: company.id,
        company: company.name,
        runId: "original",
        stage: "Jev",
        reason: "Outside CTO criteria",
        status: "pending",
        rejected: new Date().toISOString(),
      };
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", async (route) => {
        const req = route.request(),
          url = new URL(req.url()),
          p = url.pathname;
        if (url.hostname !== "127.0.0.1") return route.abort();
        const json = (body) => route.fulfill({ json: body });
        if (p === "/api/auth/config") return json({ clientId: null });
        if (p === "/api/auth/me") return json({ account: { id: "fixture", name: "Owner", isAdmin: admin } });
        if (p === "/api/sync") return json({});
        if (p === "/api/all-jobs.json" || p === "/api/in/all-jobs.json")
          return json({
            jobs: [
              {
                job_id: "one",
                company: company.name,
                title: "Platform engineer",
                domain: company.domain,
                city: "Berlin",
                url: "https://fixture.example/job",
                roles: ["backend"],
                firms: ["a16z"],
                source: "ats",
              },
            ],
          });
        if (p === "/api/admin/intelligence/companies") return json({ companies: [company] });
        if (p === "/api/admin/intelligence/workspace") {
          reads++;
          return json({
            companies: [
              company,
              ...Array.from({ length: 34 }, (_, i) => ({ id: "other-" + i, name: "Other Company " + i })),
            ],
            people: people.map((p) => ({ ...p, companyId: company.id, verification: "Verified" })),
            runs: runs.map((r) => ({
              ...r,
              companyId: company.id,
              updated: r.started,
              members: people.map((p) => p.id),
              cost: 0,
              providers: ["openai"],
            })),
            rejections: [rejected],
            activity: [],
            budgets,
            roles,
          });
        }
        if (p.endsWith("/rejections/rejected-one/approve")) {
          rejected.status = "approved";
          return json({ personId: "p1" });
        }
        if (p.endsWith("/rejections/rejected-one"))
          return json({
            id: rejected.id,
            profile: { name: rejected.name },
            company,
            company_id: company.id,
            criteria: { roles: ["CTO"] },
            run_id: "original",
            review_status: rejected.status,
            rejection_stage: "Jev",
            rejected_at: rejected.rejected,
            rejection_reason: rejected.reason,
            source_urls: ["https://fixture.example/team"],
            evidence: { excerpts: [{ quote: "Engineering team listing" }] },
            reviews: [],
            extracted_profile: { name: rejected.name },
            accepted_person_id: rejected.status === "approved" ? "p1" : null,
          });
        if (p.endsWith("/people/p1")) return json(profile);
        if (p === "/api/admin/intelligence/dashboard") {
          reads++;
          return json({ company, people, runs, budgets, roles, usage: [] });
        }
        if (p === "/api/admin/intelligence/runs") {
          const body = req.postDataJSON();
          assert.equal(body.mode, "discovery");
          assert.deepEqual(body.roles, ["CTO"]);
          assert.equal(body.searches, 2);
          assert.equal(body.people, 8);
          runs = [
            {
              id: body.id,
              mode: body.mode,
              criteria: body,
              started: new Date().toISOString(),
              status: "ready",
              phase: "extract",
              version: 0,
              cap: budgets.run * 1e6,
              found: 0,
            },
          ];
          paid++;
          return json(runs[0]);
        }
        if (p.endsWith("/history"))
          return json([
            { step: 0, provider: "openai", phase: "extract", arm: "standard", traced: true, cost: 0 },
          ]);
        if (p.endsWith("/calls/0"))
          return json({
            request: { model: "fixture", input: JSON.stringify({ company, sources: [] }) },
            structured: { people: [profile] },
            decisions: [
              {
                name: profile.name,
                action: "retained",
                reason: "Profile heading and employment history agree.",
              },
            ],
          });
        if (p.endsWith("/step")) {
          paid++;
          await heldStep;
          people = [profile];
          runs[0] = { ...runs[0], status: "complete", phase: "done", version: 1, found: 1 };
          return json(runs[0]);
        }
        if (p.startsWith("/api/")) return json({});
        try {
          const file = path.join(root, p === "/" ? "index.html" : p);
          return await route.fulfill({
            body: await fs.readFile(file),
            contentType: types[path.extname(file)] || "application/octet-stream",
          });
        } catch {
          return route.fulfill({ status: 404, body: "" });
        }
      });
      const origin = "http://127.0.0.1:4173";
      await page.goto(origin + "/intelligence.html?name=Fixture+Studio");
      await page.getByText("Administrator access is required.").waitFor();
      assert.equal(reads, 0);
      assert.equal(paid, 0);
      admin = true;
      await page.goto(origin + "/index.html");
      const link = page.getByRole("link", { name: "Enrich People" }).first();
      await link.waitFor();
      await link.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Fixture Studio" }).waitFor();
      await dialog.getByRole("tab", { name: /Positions/ }).click();
      await dialog.getByRole("link", { name: "Platform engineer" }).waitFor();
      assert.equal(paid, 0);
      await dialog.getByRole("button", { name: "Discover People" }).click();
      assert.equal(await page.getByLabel("Maximum searches").inputValue(), "3");
      assert.equal(await page.getByLabel("Maximum people").inputValue(), "20");
      await page.getByLabel("CTO", { exact: true }).check();
      await page.getByLabel("Maximum searches").fill("2");
      await page.getByLabel("Maximum people").fill("8");
      await page.getByRole("button", { name: "Start discovery" }).click();
      await dialog.getByRole("heading", { name: "Enriching profiles from sources" }).waitFor();
      await dialog.locator('li[aria-current="step"]').getByText("Enrich profiles").waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Discover People" }).count(), 0);
      await dialog.getByRole("tab", { name: /People 0/ }).click();
      await dialog
        .getByText("Matching people appear here after their profiles are scored and saved.")
        .waitFor();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      const nav = page.getByRole("navigation", { name: "Intelligence workspace" });
      await nav.getByRole("link", { name: "Run History" }).click();
      await page.getByRole("button", { name: "Fixture Studio", exact: true }).click();
      assert.ok(await dialog.getByRole("button", { name: "Resume" }).isDisabled());
      finishStep();
      await dialog.getByText("complete", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await nav.getByRole("link", { name: "Companies", exact: true }).click();
      await page.getByRole("button", { name: "Fixture Studio", exact: true }).click();
      await dialog.getByRole("heading", { name: "Discovery complete" }).waitFor();
      await dialog.getByRole("tab", { name: /People 1/ }).click();
      const coverage = dialog.getByRole("group", { name: "Profile coverage" });
      await coverage.getByRole("button", { name: "With work email 0" }).click();
      await dialog.getByRole("heading", { name: "No published work emails" }).waitFor();
      await dialog.getByRole("button", { name: "Show all people" }).click();
      await dialog.getByRole("searchbox", { name: "Search people" }).fill("nonexistent");
      await dialog.getByRole("heading", { name: "No matching people" }).waitFor();
      await dialog.getByRole("searchbox", { name: "Search people" }).fill("CTO");
      const linkedin = dialog.getByRole("link", { name: /LinkedIn for Mira/ });
      assert.equal(await linkedin.getAttribute("href"), profile.linkedin);
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await dialog.getByRole("button", { name: "Mira Sample" }).click();
      await dialog.getByText("Employment evidence").waitFor();
      await dialog.getByRole("button", { name: "Back to people" }).click();
      assert.equal(await dialog.getByRole("button", { name: "Mira Sample" }).evaluate((el) => el === document.activeElement), true);
      assert.equal(await dialog.getByRole("searchbox", { name: "Search people" }).inputValue(), "CTO");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      const search = page.getByRole("searchbox", { name: "Search Companies" });
      await search.fill("Other Company");
      await page.getByRole("button", { name: "Company / website" }).click();
      assert.equal(
        await page.getByRole("columnheader", { name: "Company / website" }).getAttribute("aria-sort"),
        "descending",
      );
      await page.getByRole("button", { name: "Next page" }).click();
      const before = page.url();
      await page.getByRole("button", { name: "Open", exact: true }).first().click();
      await page.keyboard.press("Escape");
      assert.equal(await search.inputValue(), "Other Company");
      assert.equal(new URL(page.url()).searchParams.get("page"), "2");
      await page.goto(before);

      await nav.getByRole("link", { name: "People", exact: true }).click();
      await page.getByRole("button", { name: "Filters", exact: true }).click();
      await page.getByLabel("Verified", { exact: true }).check();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Mira Sample" }).waitFor();
      await page.getByRole("tab", { name: "Rejected Candidates" }).click();
      await page.getByRole("button", { name: "Ari Fixture" }).click();
      await page.getByText("Engineering team listing", { exact: true }).waitFor();
      await page.getByText("Original extracted profile", { exact: true }).click();
      await page.getByRole("button", { name: "Approve candidate" }).click();
      await page.getByRole("button", { name: "View approved person" }).waitFor();
      await page.keyboard.press("Escape");
      await nav.getByRole("link", { name: "Run History" }).click();
      await page.getByRole("button", { name: "Fixture Studio", exact: true }).click();
      await page.getByRole("button", { name: "View call trace" }).click();
      await page.getByText("Validation decisions and reasons", { exact: true }).click();
      await page.getByText("Profile heading and employment history agree.", { exact: false }).waitFor();
      await page.keyboard.press("Escape");
      for (const view of ["Usage", "Settings", "Overview"]) {
        await nav.getByRole("link", { name: view, exact: true }).click();
        await page.getByRole("heading", { name: view, exact: true }).waitFor();
      }
      await page.getByRole("button", { name: /Registry companies/ }).click();
      assert.equal(new URL(page.url()).searchParams.get("registry"), "1");
      assert.equal(paid, 2);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log("Company intelligence desktop and mobile fixture checks passed.");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
