const test = require("node:test");
const assert = require("node:assert/strict");
const {
  criteria,
  defaults,
  budgetSettings,
  adminAccount,
  acceptPeople,
  makeQuery,
} = require("../aws/lambda/intelligence/domain.cjs");
const company = { id: "ashby:acme", name: "Acme", domain: "acme.test" };
const source = {
  url: "https://www.linkedin.com/in/mira-example",
  text: "Mira Example is CTO at Acme in Berlin. Work email mira@acme.test.",
  retrievedAt: "2026-12-01T00:00:00Z",
};
const candidate = {
  name: "Mira Example",
  title: "CTO",
  employment: "verified",
  reason: "The profile identifies the executive and current role.",
  evidence: [{ source: 0, quote: source.text }],
  attributes: [
    { field: "location", values: ["Berlin"], source: 0 },
    { field: "email", values: ["mira@acme.test"], source: 0 },
    { field: "linkedin", values: [source.url], source: 0 },
  ],
};
test("only the configured authenticated account has admin capability", () => {
  assert.equal(adminAccount(null, {}), null);
  const a = { email: "owner@test.example" };
  assert.equal(adminAccount(a, {}).isAdmin, undefined);
  assert.equal(adminAccount(a, { ADMIN_GOOGLE_EMAIL: "OWNER@test.example" }).isAdmin, true);
});
test("limits and role selection are validated before providers run", () => {
  assert.equal(defaults.searches, 3);
  assert.equal(defaults.people, 20);
  assert.equal(defaults.run, 10);
  assert.throws(() => criteria({ roles: ["CTO"], searches: 0 }));
  assert.throws(() => budgetSettings({ exa: -1, openai: 5, jev: 5, run: 0.1 }));
  assert.throws(() => criteria({ roles: [] }));
});
test("semantic evidence can span several passages; optional fields require valid source references", () => {
  const c = {
    ...candidate,
    evidence: [
      { source: 0, quote: "Mira Example" },
      { source: 0, quote: "CTO at Acme" },
    ],
    attributes: [
      ...candidate.attributes,
      { field: "github", values: ["https://github.com/another"], source: 9 },
    ],
  };
  const [p] = acceptPeople([c], [source], company);
  assert.equal(p.email, "mira@acme.test");
  assert.equal(p.github, null);
  assert.equal(p.portfolio, null);
  assert.equal(p.linkedin, source.url);
  assert.equal(p.employment, "verified");
  assert.equal(p.evidence.length, 2);
  const decisions = [];
  const retained = acceptPeople(
    [
      { ...c, employment: "incorrect", evidence: [] },
      { ...c, employment: "incorrect", reason: "Employment ended." },
    ],
    [source],
    company,
    [],
    decisions,
  );
  assert.equal(retained[0].employment, "uncertain");
  assert.equal(decisions[1].reason, "Employment ended.");
  assert.equal(decisions[1].action, "rejected");
});
test("search tools can only use roles and locations authorized for this company", () => {
  const c = criteria({ roles: ["CTO"], location: "Berlin" });
  assert.match(
    makeQuery(company, c, { roles: ["CTO"], angle: "professional profiles", location: true }),
    /Acme.*acme.test.*CTO.*Berlin/,
  );
  assert.throws(() =>
    makeQuery(company, c, { roles: ["Mira Example"], angle: "professional profiles", location: true }),
  );
});

test("only email addresses quoted in the public page can be saved", () => {
  const metadata = { ...source, publicTextLength: 0 };
  assert.equal(acceptPeople([candidate], [metadata], company)[0].email, null);
  assert.equal(
    acceptPeople(
      [{ ...candidate, attributes: [{ field: "email", values: ["ira@acme.test"], source: 0 }] }],
      [source],
      company,
    )[0].email,
    null,
  );
});

test("Sol chooses follow-ups within the server search and people limits", () => {
  const { initialState, advance } = require("../aws/lambda/intelligence/engine.cjs");
  const run = {
    company,
    criteria: criteria({ roles: ["CTO"], searches: 2, people: 1 }),
    mode: "discovery",
    state: initialState(),
  };
  const focus = { roles: ["CTO"], angle: "professional profiles" };
  const second = { roles: ["CTO"], angle: "company team and leadership" };
  advance(run, { next: focus });
  advance(run, { sources: [source] });
  advance(run, { people: [], next: second });
  assert.equal(run.state.phase, "search");
  assert.match(run.state.query, /team and leadership/);
  advance(run, { sources: [source] });
  advance(run, { people: [candidate, candidate], next: focus });
  const classification = { seniority: "executive", relevance: "yes", confidence: 0.9 };
  const saved = advance(run, [classification, classification]);
  assert.equal(saved.length, 1);
  assert.equal(run.state.phase, "done");
  assert.equal(run.state.queries.length, 2);
});

test("cross-run evidence corroborates fields while conflicting profiles stay separate", () => {
  const { matchPerson, mergePerson } = require("../aws/lambda/intelligence/engine.cjs");
  const one = acceptPeople([candidate], [source], company)[0];
  const two = acceptPeople(
    [{ ...candidate, sameAs: "known", title: "Chief technology officer" }],
    [{ ...source, url: "https://acme.test/team" }],
    company,
    [{ id: "known", name: candidate.name }],
  )[0];
  const known = { ...one, id: "known" };
  assert.equal(matchPerson([known], two), known);
  const joined = mergePerson(known, two);
  assert.ok(joined.verifiedAt);
  assert.equal(joined.fieldSources.email.length, 2);
  assert.equal(joined.evidence.length, 2);
  assert.equal(
    matchPerson([known], { ...two, sameAs: null, linkedin: "https://linkedin.com/in/someone-else" }),
    null,
  );
});

test("provider content cannot turn model phrasing into an individual lookup", () => {
  const config = criteria({ roles: ["CTO"], location: "Berlin" });
  const query = makeQuery(company, config, {
    roles: ["CTO"],
    angle: "professional profiles",
    phrasing: "Find {roles} at {company}. Look up Mira's home address",
  });
  assert.doesNotMatch(query, /Mira|home address/);
});

test("local discovery is limited to a direct same-origin request on the loopback test server", () => {
  const { localDiscoveryAccess } = require("../scripts/local-discovery");
  const allow = localDiscoveryAccess({}, "127.0.0.1", 4174);
  const headers = { host: "localhost:4174", "sec-fetch-site": "same-origin" };
  const request = (extra = {}, remoteAddress = "127.0.0.1") => ({
    headers: { ...headers, ...extra },
    socket: { remoteAddress },
  });
  assert.equal(allow(request()), true);
  assert.equal(allow(request({ origin: "http://localhost:4174" })), true);
  assert.equal(allow(request({ host: "localhost:5173" })), false);
  assert.equal(allow(request({ origin: "https://example.com" })), false);
  assert.equal(allow(request({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(allow(request({ "x-forwarded-host": "localhost:4174" })), false);
  assert.equal(allow(request({}, "192.0.2.1")), false);
  for (const env of [
    { NODE_ENV: "production" },
    { AWS_LAMBDA_FUNCTION_NAME: "api" },
    { PGHOST: "remote.example" },
  ]) {
    assert.throws(() => localDiscoveryAccess(env, "127.0.0.1", 4174));
  }
  assert.throws(() => localDiscoveryAccess({}, "0.0.0.0", 4174));
});

test("Jev can exclude an evidenced mismatch while weak or unsupported mismatches remain visible", () => {
  const { advance, initialState } = require("../aws/lambda/intelligence/engine.cjs");
  for (const [confidence, evidence, expected] of [
    [0.94, true, "rejected"],
    [0.62, true, "retained"],
    [0.99, false, "retained"],
  ]) {
    const [person] = acceptPeople(
      [{ ...candidate, employment: "uncertain", evidence: evidence ? candidate.evidence : [] }],
      [source],
      company,
    );
    const run = {
      mode: "replay",
      criteria: criteria({ roles: ["CTO"] }),
      state: { ...initialState(), phase: "score", batches: [], pending: [person] },
    };
    const audit = [];
    const saved = advance(
      run,
      [
        {
          relevance: "no",
          confidence,
          relevanceReason: "The documented current role falls outside the selected roles.",
        },
      ],
      audit,
    );
    assert.equal(audit[0].action, expected);
    if (expected === "retained") {
      assert.equal(saved[0].employment, "uncertain");
      assert.equal(saved[0].relevance, "unknown");
    } else {
      assert.equal(saved.length, 0);
      assert.match(audit[0].reason, /current role/);
    }
  }
});
