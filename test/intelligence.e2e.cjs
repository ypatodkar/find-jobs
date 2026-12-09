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
        if (p === "/api/all-jobs.json")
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
              criteria: body,
              started: new Date().toISOString(),
              status: "ready",
              phase: "plan",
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
      await page.getByText("No people discovered yet.", { exact: false }).waitFor();
      assert.equal(paid, 0);
      assert.equal(await page.getByLabel("Maximum searches").inputValue(), "3");
      assert.equal(await page.getByLabel("Maximum people").inputValue(), "20");
      await page.getByLabel("CTO", { exact: true }).check();
      await page.getByLabel("Maximum searches").fill("2");
      await page.getByLabel("Maximum people").fill("8");
      await page.getByRole("button", { name: "Enrich People" }).click();
      await page.getByText("Mira Sample", { exact: true }).waitFor();
      assert.equal(paid, 2);
      await page.getByLabel("Position", { exact: true }).fill("designer");
      await page.getByText("No people match these filters.").waitFor();
      await page.reload();
      await page.getByText("Mira Sample", { exact: true }).waitFor();
      assert.equal(paid, 2);
      await page.getByRole("button", { name: /Discovery ·/ }).click();
      await page.getByRole("button", { name: "View call trace" }).click();
      await page.getByText("Validation decisions and reasons", { exact: true }).click();
      await page.getByText("Profile heading and employment history agree.", { exact: false }).waitFor();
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
