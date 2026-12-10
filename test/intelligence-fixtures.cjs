// Run inside the temporary PostgreSQL cluster in match-feedback.integration.cjs.
// The adapters see provider-shaped responses. Every network call is intercepted.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createIntelligenceStore } = require("../aws/lambda/intelligence/store.cjs");
const { createProviders } = require("../aws/lambda/intelligence/providers.cjs");
module.exports = async function discoveryFixtures(pool) {
  const company = { id: "fixture:acme", name: "Fixture Studio", domain: "fixture.example" };
  const env = { OPENAI_API_KEY: "fixture", EXA_API_KEY: "fixture", TYPESAFE_API_KEY: "fixture" };
  const text = "Mira Sample is CTO at Fixture Studio in Berlin. Work email mira@fixture.example.";
  const person = {
    name: "Mira Sample",
    title: "CTO",
    employment: "verified",
    reason: "The profile and team listing establish current employment.",
    location: "Berlin",
    attributes: [{ field: "email", values: ["mira@fixture.example"], source: 0 }],
    evidence: [{ source: 0, quote: text }],
  };
  const requests = [];
  const execute = createProviders(env, async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    if (url === "https://api.openai.com/v1/responses") {
      assert.equal(body.model, "gpt-6.2-sol");
      const input = JSON.parse(body.input);
      const decision = input.sources.length
        ? { people: [{ ...person, sameAs: input.knownPeople?.[0]?.id }], skippedSources: [] }
        : {
            next: {
              roles: ["CTO"],
              angle: "professional profiles",
              phrasing: "Find {roles} at {company} in {location}",
            },
          };
      return Response.json({
        output: [{ type: "function_call", name: "decide", arguments: JSON.stringify(decision) }],
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    }
    if (url === "https://api.exa.ai/search")
      return Response.json({
        results: [{ url: "https://fixture.example/team", text }],
        costDollars: { total: body.type === "deep" ? 0.012 : 0.007 },
        output:
          body.type === "deep" ? { content: { people: [{ name: person.name }] }, grounding: [] } : undefined,
      });
    assert.equal(url, "https://api.typesafe.ai/v1/systemone");
    return Response.json({
      model: body.model,
      answers: {
        fit0: { type: "choice", choice: "yes", confidence: 0.95 },
        role0: { type: "choice", choice: "r0", confidence: 0.91 },
        level0: { type: "choice", choice: "executive", confidence: 0.98 },
      },
      usage: { input_tokens: 320 },
    });
  });
  const store = createIntelligenceStore(pool, env, execute);
  const start = (extra = {}) =>
    store.start(company, {
      id: randomUUID(),
      roles: ["CTO"],
      location: "Berlin",
      mode: "discovery",
      ...extra,
    });
  const finish = async (r) => {
    for (let i = 0; r.status === "ready" && i < 20; i++) r = await store.step(r.id, r.version);
    return r;
  };
  const empty = await store.dashboard(company);
  assert.equal(empty.people.length, 0);
  assert.equal(requests.length, 0);
  assert.equal(empty.budgets.run, 10);
  const normal = await start();
  assert.equal(normal.cap, 10_000_000);
  assert.equal(requests.length, 0);
  const [first, duplicate] = await Promise.all([store.step(normal.id, 0), store.step(normal.id, 0)]);
  assert.equal(requests.length, 1);
  assert.ok(["working", "ready"].includes(duplicate.status));
  const completed = await finish(first.status === "ready" ? first : duplicate);
  assert.equal(completed.status, "complete");
  assert.equal(completed.found, 1);
  let dash = await store.dashboard(company);
  assert.equal(dash.people[0].email, "mira@fixture.example");
  assert.equal(dash.people[0].github, null);
  assert.equal(dash.people[0].seniority, "executive");
  assert.equal(dash.people[0].evidence.length, 1);
  const originalId = dash.people[0].id;
  const retrieved = () => requests.filter((r) => r.url.includes("api.exa.ai"));
  const cached = await finish(await start());
  assert.ok((await store.history(cached.id)).some((c) => c.cached && c.cost === 0));
  assert.equal(retrieved().length, 1);
  const fresh = await finish(await start({ fresh: true }));
  assert.equal(retrieved().length, 2);
  assert.equal(fresh.status, "complete");
  dash = await store.dashboard(company);
  assert.equal(dash.people.length, 1);
  assert.equal(dash.people[0].id, originalId);
  await pool.query("UPDATE intelligence_calls SET started_at=now()-interval '31 days' WHERE provider='exa'");
  await finish(await start());
  assert.equal(retrieved().length, 3);
  const pilot = await finish(await start({ mode: "comparison" }));
  assert.equal(pilot.cap, 1000000);
  assert.equal(pilot.status, "complete");
  assert.equal(pilot.comparison.deep.people.length, 1);
  assert.equal(pilot.comparison.standard.people.length, 1);
  const [standard, deep] = retrieved()
    .slice(-2)
    .map((r) => r.body);
  assert.equal(standard.type, "auto");
  assert.equal(deep.type, "deep");
  assert.equal(standard.query, deep.query);
  assert.ok(deep.outputSchema);
  const replay = await finish(await store.replay([normal.id, pilot.id]));
  assert.equal(replay.status, "complete");
  assert.equal(replay.found, 1);
  const replayCalls = await store.history(replay.id);
  assert.ok(replayCalls.every((c) => c.provider !== "exa" && c.phase !== "plan"));
  const originalExa = await store.trace(normal.id, 1);
  assert.equal(originalExa.response.results[0].text, text);
  const extraction = await store.trace(replay.id, 0),
    scoring = await store.trace(replay.id, 1);
  assert.equal(extraction.structured.people[0].name, person.name);
  assert.equal(extraction.decisions[0].employment, "verified");
  assert.ok(extraction.request.input);
  assert.ok(extraction.replayedFrom);
  assert.equal(scoring.response.answers.role0.choice, "r0");
  assert.equal(scoring.persisted[0].profile.id, originalId);
  const beforeRescore = requests.length;
  const rescore = await finish(await store.replay([replay.id], { rescore: true }));
  assert.equal(rescore.status, "complete");
  assert.equal(rescore.found, 1);
  assert.ok(requests.slice(beforeRescore).every((r) => r.url.includes("typesafe")));
  assert.equal((await store.dashboard(company)).people[0].id, originalId);
  await assert.rejects(start({ mode: "comparison", searches: 1 }), /two searches/);
  await store.settings({ exa: 10, openai: 5, jev: 5, run: 0 });
  let before = requests.length;
  assert.equal((await finish(await start())).status, "stopped");
  assert.equal(requests.length, before);
  await store.settings({ exa: 0, openai: 5, jev: 5, run: 0.1 });
  assert.equal((await finish(await start({ fresh: true }))).status, "stopped");
  assert.equal(requests.length, before + 1);
  await store.settings({ exa: 10, openai: 5, jev: 5, run: 0.1 });
  const bad = createIntelligenceStore(pool, env, async () => {
    throw Error("unknown provider outcome");
  });
  const broken = await start();
  const stopped = await bad.step(broken.id, 0);
  assert.equal(stopped.status, "stopped");
  assert.ok((await bad.history(broken.id))[0].cost > 0);
  assert.equal((await bad.step(broken.id, 0)).status, "stopped");

  const firstRun = await start(),
    secondRun = await start();
  const row = (await pool.query("SELECT * FROM intelligence_runs WHERE id=$1", [firstRun.id])).rows[0];
  const { reserve } = require("../aws/lambda/intelligence/providers.cjs").prepare(row);
  const used = (await store.ledger()).find((r) => r.provider === "openai").cost;
  await store.settings({ exa: 10, openai: (used + reserve + 1) / 1e6, jev: 5, run: 0.1 });
  let dispatched, release;
  const started = new Promise((resolve) => {
    dispatched = resolve;
  });
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const slow = createIntelligenceStore(pool, env, async (operation) => {
    dispatched();
    await hold;
    return execute(operation);
  });
  const work = slow.step(firstRun.id, 0);
  try {
    await started;
    assert.match((await store.step(secondRun.id, 0)).error, /budget/);
    // An expired in-flight operation is never dispatched again.
    await pool.query("UPDATE intelligence_runs SET updated_at=now()-interval '3 minutes' WHERE id=$1", [
      firstRun.id,
    ]);
    assert.match((await store.step(firstRun.id, 0)).error, /Interrupted/);
  } finally {
    release();
    await work;
  }
  assert.equal((await store.history(firstRun.id))[0].cost, reserve);
  const { workspace } = require("../aws/lambda/intelligence/workspace.cjs");
  const previousRequests = requests.length;
  const overview = await workspace(pool, [company], store);
  const normalSummary = overview.runs.find((r) => r.id === normal.id);
  assert.equal(normalSummary.retrieved, 1);
  assert.equal(normalSummary.extracted, 1);
  assert.equal(normalSummary.saved, 1);
  assert.equal(normalSummary.accepted, 1);
  assert.equal(normalSummary.rejected, 0);
  assert.equal(overview.people[0].verification, "Verified");
  assert.equal(overview.people[0].id, originalId);
  assert.ok(overview.people[0].lastSeen);
  assert.ok(overview.activity.some((r) => r.hits > 0));
  assert.equal(overview.runs.find((r) => r.id === pilot.id).saved, 0);
  // Historical fixtures keep their retrievals even when candidate-level logging is absent.
  await pool.query("UPDATE intelligence_calls SET trace=NULL WHERE run_id=$1", [normal.id]);
  const legacy = (await workspace(pool, [company], store)).runs.find((r) => r.id === normal.id);
  assert.equal(legacy.retrieved, 1);
  assert.equal(legacy.extracted, null);
  assert.equal(legacy.accepted, null);
  assert.equal(legacy.rejected, null);
  assert.equal(requests.length, previousRequests);
  // Archive all exclusions against the exact extraction slot and review old evidence in a new context.
  await store.settings({ exa: 10, openai: 20, jev: 5, run: 10 });
  const providers = [];
  const candidate = {
    ...person,
    attributes: [
      ...person.attributes,
      { field: "linkedin", source: 0, values: ["https://linkedin.com/in/fixture-mira"] },
    ],
    sameAs: originalId,
  };
  const reviewing = createIntelligenceStore(pool, env, async (op) => {
    providers.push(op.provider);
    if (op.provider === "openai") {
      const input = JSON.parse(op.body.input);
      return {
        data: {
          people: input.reviewTarget
            ? [candidate]
            : [{ ...candidate, employment: "incorrect" }, { ...candidate, name: null }, candidate],
          skippedSources: [],
        },
        cost: 0,
      };
    }
    assert.equal(op.provider, "jev");
    const expanded = op.body.state.roles.includes("Entire Engineering Team");
    return {
      data: [
        {
          role: "Engineering",
          relevance: expanded ? "yes" : "no",
          relevanceReason: expanded ? "Matches engineering" : "Outside CTO search",
          confidence: 0.96,
          relevanceScore: expanded ? 0.98 : 0.04,
        },
      ],
      cost: 0,
    };
  });
  async function reviewFinish(r) {
    while (r.status === "ready") r = await reviewing.step(r.id, r.version);
    assert.equal(r.status, "complete");
    return r;
  }
  const replayed = await reviewFinish(await reviewing.replay([normal.id]));
  const archived = (
    await pool.query(
      "SELECT * FROM intelligence_rejected_candidates WHERE run_id=$1 ORDER BY step,decision_index",
      [replayed.id],
    )
  ).rows;
  assert.deepEqual(
    archived.map((r) => r.rejection_stage),
    ["OpenAI", "validation", "Jev"],
  );
  assert.equal(archived[1].profile.linkedin, candidate.attributes[1].values[0]);
  for (const r of archived) {
    assert.deepEqual(r.source_urls, ["https://fixture.example/team"]);
    assert.ok(r.evidence.sources[0].text.includes("Mira"));
  }
  const target = archived[2],
    request = { id: randomUUID(), roles: ["Entire Engineering Team"] };
  assert.equal(target.relevance_score, 0.04);
  assert.deepEqual(target.extracted_profile, candidate);
  const review = await reviewing.reevaluate(target.id, request);
  assert.equal((await reviewing.reevaluate(target.id, request)).id, review.id);
  const beforeReview = providers.length;
  await reviewFinish(review);
  assert.deepEqual(providers.slice(beforeReview), ["jev"]);
  const assessed = await reviewing.rejectedDetail(target.id);
  assert.equal(assessed.review_status, "evaluated");
  assert.equal(assessed.reviews[0].assessment.verdict, "retained");
  assert.equal(assessed.rejection_reason, "Outside CTO search");
  assert.equal((await reviewing.trace(review.id, 0)).persisted.length, 0);
  const extractReview = await reviewing.reevaluate(archived[0].id, { ...request, id: randomUUID() });
  const beforeExtract = providers.length;
  await reviewFinish(extractReview);
  assert.deepEqual(providers.slice(beforeExtract), ["openai", "jev"]);
  const approved = await Promise.all([reviewing.approve(target.id, {}), reviewing.approve(target.id, {})]);
  assert.deepEqual(approved, [{ personId: originalId }, { personId: originalId }]);
  assert.equal((await reviewing.dashboard(company)).people.length, 1);
  assert.equal((await reviewing.rejectedDetail(target.id)).review_status, "approved");
  const secondId = randomUUID(),
    github = "https://github.com/fixture-other";
  await pool.query("INSERT INTO intelligence_people(id,company_id,profile) VALUES($1,$2,$3)", [
    secondId,
    company.id,
    { id: secondId, name: "Other engineer", github, evidence: [] },
  ]);
  const conflicting = {
    ...candidate,
    attributes: [...candidate.attributes, { field: "github", values: [github], source: 0 }],
  };
  const conflictStore = createIntelligenceStore(pool, env, async (op) => ({
    cost: 0,
    data:
      op.provider === "openai"
        ? { people: [conflicting], skippedSources: [] }
        : [{ relevance: "yes", confidence: 0.92, relevanceScore: 0.91 }],
  }));
  let conflictRun = await conflictStore.replay([normal.id]);
  while (conflictRun.status === "ready")
    conflictRun = await conflictStore.step(conflictRun.id, conflictRun.version);
  assert.equal(conflictRun.status, "complete");
  const conflict = (
    await pool.query("SELECT * FROM intelligence_rejected_candidates WHERE run_id=$1", [conflictRun.id])
  ).rows[0];
  assert.equal(conflict.rejection_stage, "deduplication");
  assert.equal(conflict.relevance_score, 0.91);
  assert.deepEqual(conflict.extracted_profile, conflicting);
  await assert.rejects(conflictStore.approve(conflict.id, {}), /different people/);
  assert.equal((await conflictStore.approve(conflict.id, { personId: originalId })).personId, originalId);
  const afterConflict = (await conflictStore.dashboard(company)).people;
  assert.equal(afterConflict.length, 2);
  assert.equal(afterConflict.filter((p) => p.github === github).length, 1);
  // Recover missing audit rows from recorded decisions without a provider request.
  const { backfillRejected } = require("../aws/lambda/intelligence/rejected.cjs");
  await pool.query("DELETE FROM intelligence_rejected_candidates WHERE id=$1", [archived[1].id]);
  await backfillRejected(pool);
  await backfillRejected(pool);
  assert.equal(
    (
      await pool.query("SELECT count(*)::int AS n FROM intelligence_rejected_candidates WHERE run_id=$1", [
        replayed.id,
      ])
    ).rows[0].n,
    3,
  );
  const evidence = (
    await pool.query(
      "SELECT * FROM intelligence_company_evidence WHERE company_id=$1 AND started_at < now()-interval '30 days' AND raw_response IS NOT NULL",
      [company.id],
    )
  ).rows;
  assert.ok(evidence.some((c) => c.raw_response.results[0].text === text));
  await assert.rejects(start({ id: normal.id, people: 1 }), /already in use/);
};
