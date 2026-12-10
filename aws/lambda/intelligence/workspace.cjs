// Project historical data in PostgreSQL. Raw sources and provider payloads are
// fetched only when the administrator opens a timeline step.
async function workspace(db, registry, store) {
  const [runRows, callRows, profiles, budgets, rejected] = await Promise.all([
    db.query(`SELECT id, company_id, company, criteria, mode, cap::float8, status, version, error,
      started_at AS started, updated_at AS updated, state->>'phase' AS phase,
      jsonb_array_length(state->'found') AS found, state->'comparison' AS comparison,
      state->>'reviewCandidate' AS "reviewCandidate", state->'scoringOnly' AS "scoringOnly", ARRAY(SELECT p->>'id' FROM jsonb_array_elements(state->'found') p WHERE p->>'id' IS NOT NULL) AS members
      FROM intelligence_runs ORDER BY started_at DESC`),
    db.query(`SELECT run_id, provider, phase, cached, cost::float8, started_at, trace ? 'persisted' AS receipts,
      jsonb_array_length(retrieval->'sources') AS retrieved,
      jsonb_array_length(trace->'structured'->'people') AS extracted,
      CASE WHEN trace ? 'decisions' THEN jsonb_array_length(jsonb_path_query_array(trace->'decisions','$[*] ? (@.action == "rejected" || @.action == "invalid" || @.action == "unresolved" || @.action == "limit")')) END AS rejected,
      CASE WHEN trace ? 'decisions' AND phase='score' THEN jsonb_array_length(jsonb_path_query_array(trace->'decisions','$[*] ? (@.action == "retained")')) END AS accepted,
      ARRAY(SELECT p->'profile'->>'id' FROM jsonb_array_elements(trace->'persisted') p) AS saved
      FROM intelligence_calls`),
    db.query(`SELECT id,company_id,profile->>'name' AS name,profile->>'title' AS title,
      profile->>'role' AS role,profile->>'location' AS location,profile->>'seniority' AS seniority,
      profile->>'linkedin' AS linkedin,profile->>'github' AS github,profile->>'portfolio' AS portfolio,
      profile->>'email' AS email,profile->>'relevance' AS relevance,
      CASE WHEN profile->>'employment'='incorrect' THEN 'No current employment'
        WHEN profile->>'employment'='verified' OR profile->>'verifiedAt' IS NOT NULL THEN 'Verified'
        WHEN jsonb_array_length(COALESCE(profile->'evidence','[]'))>0 THEN 'Uncertain'
        ELSE 'No evidence' END AS verification FROM intelligence_people`),
    store.budgets(),
    db.query(`SELECT a.id,a.company_id AS "companyId", a.run_id AS "runId",a.rejected_at AS rejected,
      r.company->>'name' AS company, coalesce(a.profile->>'name',a.extracted_profile->>'name') AS name,
      coalesce(a.profile->>'title',a.extracted_profile->>'title') AS title,
      coalesce(a.profile->>'role',a.evidence->'classification'->>'role') AS role,
      a.rejection_stage AS stage,a.rejection_reason AS reason,a.review_status AS status
      FROM intelligence_rejected_candidates a JOIN intelligence_runs r ON r.id=a.run_id ORDER BY a.rejected_at DESC`),
  ]);
  const companies = new Map(registry.map((c) => [c.id, c]));
  const runMap = new Map(runRows.rows.map((r) => [r.id, r]));
  const activity = new Map(),
    steps = new Map(),
    lastSeen = new Map();
  for (const c of callRows.rows) {
    const r = runMap.get(c.run_id);
    if (!r) continue;
    if (!steps.has(r.id)) steps.set(r.id, []);
    steps.get(r.id).push(c);
    const month = new Date(c.started_at).toISOString().slice(0, 7);
    const key = JSON.stringify([month, r.company_id, c.provider]);
    const row = activity.get(key) || {
      month,
      companyId: r.company_id,
      provider: c.provider,
      cost: 0,
      calls: 0,
      hits: 0,
    };
    row.cost += c.cost;
    if (c.cached) row.hits++;
    else row.calls++;
    activity.set(key, row);
    for (const id of c.saved)
      if (!lastSeen.has(id) || lastSeen.get(id) < c.started_at) lastSeen.set(id, c.started_at);
  }
  const sum = (rows, k) => (rows.some((x) => x[k] == null) ? null : rows.reduce((n, x) => n + x[k], 0));
  const runs = runRows.rows.map(({ company, company_id, members, ...r }) => {
    if (!companies.has(company_id)) companies.set(company_id, { ...company, archived: true });
    const calls = steps.get(r.id) || [],
      scoring = calls.filter((c) => c.phase === "score"),
      extraction = calls.filter((c) => c.phase === "extract"),
      searches = calls.filter((c) => c.phase === "search");
    const hasReceipts = scoring.length > 0 && scoring.every((c) => c.receipts);
    const written = calls.flatMap((c) => c.saved).filter(Boolean);
    const ids = [...new Set(hasReceipts ? written : [...members, ...written])];
    // A comparison evaluates arms without writing directory profiles.
    const saved =
      r.mode === "comparison" ? 0 : hasReceipts ? ids.length : ids.length === r.found ? r.found : null;
    if (r.mode !== "comparison")
      for (const id of ids)
        if (!written.includes(id) && (!lastSeen.has(id) || lastSeen.get(id) < r.updated))
          lastSeen.set(id, r.updated);
    return {
      ...r,
      companyId: company_id,
      members: r.mode === "comparison" ? [] : ids,
      saved,
      searches: searches.length,
      retrieved: sum(searches, "retrieved"),
      extracted: sum(extraction, "extracted"),
      accepted: sum(scoring, "accepted"),
      rejected: sum([...extraction, ...scoring], "rejected"),
      cost: sum(calls, "cost"),
      providers: [...new Set(calls.map((c) => c.provider))],
    };
  });
  return {
    companies: [...companies.values()],
    runs,
    rejections: rejected.rows,
    people: profiles.rows.map(({ company_id, ...p }) => ({
      ...p,
      companyId: company_id,
      lastSeen: lastSeen.get(p.id) || null,
    })),
    activity: [...activity.values()],
    budgets,
  };
}
module.exports = { workspace };
