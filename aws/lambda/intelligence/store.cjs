const { isDeepStrictEqual } = require("node:util");
const { randomUUID } = require("node:crypto");
const { digest, error, budgetSettings, criteria, acceptPeople } = require("./domain.cjs");
const {
  ambiguous,
  loadReplayBatch,
  initialState,
  matchPerson,
  mergePerson,
  advance,
} = require("./engine.cjs");
const { prepare, createProviders, envKey } = require("./providers.cjs");
const rejected = require("./rejected.cjs");
const micro = (dollars) => Math.floor(dollars * 1e6);
const month = "date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'";
const uuid = (value) => typeof value === "string" && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const view = (r) => ({
  id: r.id,
  mode: r.mode,
  criteria: r.criteria,
  status: r.status,
  phase: r.state.phase,
  version: r.version,
  error: r.error,
  started: r.started_at,
  updated: r.updated_at,
  cap: Number(r.cap),
  found: r.state.found.length,
  comparison: r.state.comparison,
  replayOf: r.state.replayOf,
  scoringOnly: r.state.scoringOnly,
  reviewCandidate: r.state.reviewCandidate,
  personIds:
    r.status === "complete" && r.mode !== "comparison" && r.state.found.every((p) => p.id)
      ? r.state.found.map((p) => p.id)
      : undefined,
  unresolved: (r.state.unresolved || []).map((p) => p.name),
});
async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize the short reservation and merge transactions, never provider I/O.
    await client.query("SELECT pg_advisory_xact_lock(60249317)");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
async function savePeople(db, run, items, decisions) {
  const persisted = [];
  if (!items.length) return persisted;
  const { rows } = await db.query("SELECT id,profile FROM intelligence_people WHERE company_id=$1", [
    run.company_id,
  ]);
  const profiles = rows.map((r) => ({ ...r.profile, id: r.id }));
  for (const person of items) {
    const old = matchPerson(profiles, person);
    if (old === ambiguous) {
      (run.state.unresolved ||= []).push(person);
      for (const decision of decisions.filter((d) => d.action === "retained" && d.personId === person.id)) {
        Object.assign(decision, {
          action: "unresolved",
          profile: person,
          reason: "Conflicting identity references during persistence.",
        });
      }
      if (!profiles.some((p) => p.id === person.id))
        run.state.found = run.state.found.filter((p) => p.id !== person.id);
      continue;
    }
    const merged = mergePerson(old || {}, person);
    merged.id = old?.id || person.id || randomUUID();
    const found = run.state.found.find((p) => p.id === person.id);
    if (found) found.id = merged.id;
    await db.query(
      "INSERT INTO intelligence_people(id,company_id,profile) VALUES ($1,$2,$3) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile",
      [merged.id, run.company_id, merged],
    );
    persisted.push({ action: old ? "merged" : "created", profile: merged });
    if (old) Object.assign(old, merged);
    else profiles.push(merged);
  }
  return persisted;
}
function createIntelligenceStore(pool, env, execute = createProviders(env)) {
  const budgets = async (db = pool) =>
    (await db.query("SELECT budgets FROM intelligence_settings WHERE singleton")).rows[0].budgets;
  const ledger = async (db = pool) =>
    (
      await db.query(
        "SELECT provider,sum(cost)::float8 AS cost FROM intelligence_calls WHERE started_at >= " +
          month +
          " GROUP BY provider",
      )
    ).rows;
  async function start(company, body) {
    if (!uuid(body.id) || !["comparison", "discovery"].includes(body.mode))
      throw error(400, "Invalid run request.");
    const config = criteria(body);
    if (body.mode === "comparison" && config.searches < 2)
      throw error(400, "Allow at least two searches to compare standard and Deep Search.");
    return transaction(pool, async (db) => {
      const settings = await budgets(db);
      const r = await db.query(
        "INSERT INTO intelligence_runs(id,company_id,company,criteria,mode,cap,state) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING *",
        [
          body.id,
          company.id,
          company,
          config,
          body.mode,
          micro(body.mode === "comparison" ? 1 : settings.run),
          initialState(),
        ],
      );
      const row =
        r.rows[0] || (await db.query("SELECT * FROM intelligence_runs WHERE id=$1", [body.id])).rows[0];
      if (row.company_id !== company.id || row.mode !== body.mode || !isDeepStrictEqual(row.criteria, config))
        throw error(409, "This run ID is already in use.");
      return view(row);
    });
  }
  async function reserve(id, version) {
    if (!uuid(id) || !Number.isInteger(version)) throw error(400, "Invalid run step.");
    return transaction(pool, async (db) => {
      const run = (await db.query("SELECT * FROM intelligence_runs WHERE id=$1 FOR UPDATE", [id])).rows[0];
      if (!run) throw error(404, "Run not found.");
      const stop = async (message) => {
        const stopped = await db.query(
          "UPDATE intelligence_runs SET status='stopped',error=$2,updated_at=now() WHERE id=$1 RETURNING *",
          [id, message],
        );
        return { view: view(stopped.rows[0]) };
      };
      if (run.status === "working" && Date.now() - new Date(run.updated_at) > 120000) {
        await db.query(
          "UPDATE intelligence_calls SET error='Provider outcome unknown',finished_at=now() WHERE run_id=$1 AND step=$2 AND finished_at IS NULL",
          [id, run.version],
        );
        return stop("Interrupted provider call. Its budget reservation has been retained.");
      }
      if (run.status !== "ready" || run.version !== version) return { view: view(run) };
      if (version === 0) {
        const missing = Object.entries(envKey)
          .filter(
            ([name, key]) =>
              !(run.mode === "replay" && (name === "exa" || (name === "openai" && run.state.scoringOnly))) &&
              !env[key],
          )
          .map(([name]) => name);
        if (missing.length)
          return stop("Configure server keys before discovery: " + missing.join(", ") + ".");
      }
      if (run.state.phase === "extract") {
        const existing =
          run.mode === "comparison"
            ? []
            : (
                await db.query("SELECT profile FROM intelligence_people WHERE company_id=$1", [
                  run.company_id,
                ])
              ).rows.map((r) => r.profile);
        const known = new Map();
        for (const p of [...existing, ...run.state.found])
          if (p.id)
            known.set(p.id, {
              id: p.id,
              name: p.name,
              title: p.title,
              location: p.location,
              linkedin: p.linkedin,
              github: p.github,
            });
        run.knownPeople = [...known.values()];
      }
      if (run.mode === "replay" && !["extract", "score"].includes(run.state.phase))
        return stop("Replay can only extract or score stored results.");
      const operation = prepare(run);
      const key =
        operation.provider === "exa" ? digest(JSON.stringify([run.company_id, operation.body])) : null;
      let cached = null;
      if (key && !run.criteria.fresh && run.mode === "discovery") {
        cached = (
          await db.query(
            "SELECT retrieval,run_id,step FROM intelligence_calls WHERE cache_key=$1 AND retrieval IS NOT NULL AND NOT cached AND started_at>now()-interval '30 days' ORDER BY started_at DESC LIMIT 1",
            [key],
          )
        ).rows[0];
      }
      const cost = cached ? 0 : operation.reserve;
      if (!cached && !env[envKey[operation.provider]])
        return stop(operation.provider + " key is missing on the server.");
      const settings = await budgets(db);
      const balance = await ledger(db);
      const monthly = balance.find((r) => r.provider === operation.provider)?.cost || 0;
      const spent = Number(
        (await db.query("SELECT coalesce(sum(cost),0) AS cost FROM intelligence_calls WHERE run_id=$1", [id]))
          .rows[0].cost,
      );
      if (cost && (cost + spent > Number(run.cap) || cost + monthly > micro(settings[operation.provider])))
        return stop("The next " + operation.provider + " call would exceed the run or monthly budget.");
      await db.query(
        "INSERT INTO intelligence_calls(run_id,step,provider,phase,arm,query,cache_key,cached,cost,trace) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          id,
          version,
          operation.provider,
          run.state.phase,
          run.state.arm,
          operation.provider === "exa" ? run.state.query : null,
          key,
          !!cached,
          cost,
          {
            request: operation.body,
            ...(cached ? { cachedFrom: { run: cached.run_id, step: cached.step } } : {}),
            ...(run.mode === "replay" ? { replayedFrom: run.state.origin } : {}),
            ...(run.state.reviewCandidate ? { reviewCandidate: run.state.reviewCandidate } : {}),
          },
        ],
      );
      await db.query("UPDATE intelligence_runs SET status='working',updated_at=now() WHERE id=$1", [id]);
      return { run, operation, cached };
    });
  }
  async function step(id, version) {
    const job = await reserve(id, version);
    if (job.view) return job.view;
    const { run, operation, cached } = job;
    let result,
      message,
      people = [],
      failedResponse;
    const decisions = [];
    try {
      result = cached
        ? { data: cached.retrieval, cost: 0, usage: {}, estimated: false }
        : await execute(operation);
      if (run.state.reviewCandidate && operation.provider === "openai" && result.data.people?.length > 1)
        throw error(422, "Review returned multiple identities. Inspect the saved response before approving.");
      people = advance(run, result.data, decisions);
      if (run.state.reviewCandidate && run.state.phase === "done") {
        const decision = decisions.find((d) =>
          ["rejected", "invalid", "retained", "unresolved"].includes(d.action),
        );
        run.state.assessment = {
          verdict: decision?.action || "unresolved",
          reason: decision?.reason || "The saved evidence did not establish this candidate’s identity.",
          profile: people[0] || decision?.profile || null,
        };
        run.state.found = [];
      }
    } catch (e) {
      failedResponse = e.providerResponse;
      message = e.status ? e.message : "The " + operation.provider + " response could not be processed.";
    }
    return transaction(pool, async (db) => {
      const current = (await db.query("SELECT * FROM intelligence_runs WHERE id=$1 FOR UPDATE", [id]))
        .rows[0];
      if (current.status !== "working" || current.version !== version) return view(current);
      const cost = result?.cost ?? operation.reserve;
      const persisted = run.state.reviewCandidate ? [] : await savePeople(db, run, people, decisions);
      const trace = { response: result?.response ?? failedResponse, decisions, persisted };
      if (operation.provider === "openai" && result) trace.structured = result.data;
      const completedCall = await db.query(
        "UPDATE intelligence_calls SET cost=$3,usage=$4,estimated=$5,retrieval=$6,error=$7,trace=trace || $8::jsonb,finished_at=now() WHERE run_id=$1 AND step=$2 RETURNING phase,step,trace,finished_at",
        [
          id,
          version,
          cost,
          result?.usage ?? {},
          result?.estimated ?? true,
          operation.provider === "exa" ? result?.data : null,
          message,
          trace,
        ],
      );

      const status = message ? "stopped" : run.state.phase === "done" ? "complete" : "ready";
      await rejected.archiveCall(db, {
        ...completedCall.rows[0],
        run_id: id,
        company_id: run.company_id,
        company: run.company,
      });
      if (run.state.reviewCandidate && status === "complete")
        await db.query(
          "UPDATE intelligence_rejected_candidates SET review_status='evaluated' WHERE id=$1 AND review_status='pending'",
          [run.state.reviewCandidate],
        );
      const updated = await db.query(
        "UPDATE intelligence_runs SET state=$2,status=$3,error=$4,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",
        [id, run.state, status, message],
      );
      return view(updated.rows[0]);
    });
  }
  return {
    start,
    step,
    budgets,
    ledger,
    async rejectedDetail(id) {
      if (!uuid(id)) throw error(400, "Invalid candidate ID.");
      return { ...(await rejected.rejection(pool, id)), reviews: await rejected.reviews(pool, id) };
    },
    async approve(id, body) {
      if (!uuid(id)) throw error(400, "Invalid candidate ID.");
      return transaction(pool, (db) => rejected.approve(db, id, body));
    },
    async reevaluate(id, body) {
      if (!uuid(id) || !uuid(body.id)) throw error(400, "Invalid review request.");
      return transaction(pool, async (db) => {
        const row = await rejected.rejection(db, id);
        const config = body.roles
          ? criteria({ ...row.criteria, ...body, people: 1, searches: 1, fresh: false })
          : { ...row.criteria, people: 1, searches: 1, fresh: false };
        const existing = (
          await db.query(
            "SELECT * FROM intelligence_runs WHERE id=$1 OR (state->>'reviewCandidate'=$2 AND status IN ('ready','working')) ORDER BY (id=$1) DESC LIMIT 1",
            [body.id, id],
          )
        ).rows[0];
        if (existing) {
          if (existing.state.reviewCandidate !== id || !isDeepStrictEqual(config, existing.criteria))
            throw error(409, "A different review is already using this run or candidate.");
          return view(existing);
        }
        const s = initialState();
        Object.assign(s, {
          reviewCandidate: id,
          batches: [],
          origin: { run: row.run_id, step: row.step },
          sources: row.evidence.sources?.length ? row.evidence.sources : row.evidence.contextSources || [],
          structured: row.evidence.deepFindings,
        });
        if (
          row.profile.name &&
          (row.rejection_stage === "Jev" || row.rejection_reason === "Configured people limit reached.")
        ) {
          s.phase = "score";
          s.pending = [row.profile];
          s.scoringOnly = true;
        } else {
          if (!s.sources.length && !s.structured)
            throw error(
              422,
              "No cited source was saved for this candidate. Inspect the original profile for manual review.",
            );
          s.phase = "extract";
          s.reviewTarget = {
            name: row.profile.name,
            title: row.profile.title,
            linkedin: row.profile.linkedin,
            github: row.profile.github,
            originalExtraction: row.extracted_profile,
          };
        }
        const review = (
          await db.query(
            "INSERT INTO intelligence_runs(id,company_id,company,criteria,mode,cap,state) VALUES($1,$2,$3,$4,'replay',$5,$6) RETURNING *",
            [body.id, row.company_id, row.company, config, micro((await budgets(db)).run), s],
          )
        ).rows[0];
        return view(review);
      });
    },
    async settings(body) {
      const value = budgetSettings(body);
      return transaction(pool, async (db) => {
        await db.query("UPDATE intelligence_settings SET budgets=$1 WHERE singleton", [value]);
        return value;
      });
    },
    async dashboard(company) {
      const people = (
        await pool.query(
          "SELECT profile FROM intelligence_people WHERE company_id=$1 ORDER BY profile->>'name'",
          [company.id],
        )
      ).rows.map((r) => r.profile);
      const runs = (
        await pool.query("SELECT * FROM intelligence_runs WHERE company_id=$1 ORDER BY started_at DESC", [
          company.id,
        ])
      ).rows.map(view);
      return { company, people, runs, budgets: await budgets(), usage: await ledger() };
    },
    async trace(id, step) {
      if (!uuid(id) || !Number.isSafeInteger(step) || step < 0) throw error(400, "Invalid call.");
      const row = (
        await pool.query("SELECT trace FROM intelligence_calls WHERE run_id=$1 AND step=$2", [id, step])
      ).rows[0];
      if (!row) throw error(404, "Call not found.");
      return row.trace || { legacy: true };
    },
    async replay(ids, { rescore = false } = {}) {
      if (!ids.length || !ids.every(uuid)) throw error(400, "Provide original run IDs.");
      return transaction(pool, async (db) => {
        const originals = (
          await db.query("SELECT * FROM intelligence_runs WHERE id=ANY($1::uuid[]) ORDER BY started_at", [
            ids,
          ])
        ).rows;
        const first = originals[0];
        if (
          originals.length !== ids.length ||
          originals.some(
            (r) => r.company_id !== first.company_id || !isDeepStrictEqual(r.criteria, first.criteria),
          )
        )
          throw error(400, "Replay requires runs for the same company and criteria.");
        const s = initialState();
        s.replayOf = ids;
        s.batches = [];
        if (rescore) {
          const calls = (
            await db.query(
              "SELECT e.run_id,e.step,e.arm,e.trace AS extraction,j.trace AS scoring FROM intelligence_calls e JOIN intelligence_calls j ON j.run_id=e.run_id AND j.step=e.step+1 AND j.phase='score' WHERE e.run_id=ANY($1::uuid[]) AND e.phase='extract' AND e.error IS NULL AND j.error IS NULL ORDER BY e.started_at",
              [ids],
            )
          ).rows;
          for (const call of calls) {
            if (!call.extraction?.structured || !call.scoring)
              throw error(400, "Scoring replay requires recorded extraction and scoring traces.");
            const input = JSON.parse(call.extraction.request.input);
            const pending = acceptPeople(
              call.extraction.structured.people,
              input.sources,
              first.company,
              input.knownPeople,
            );
            // Scoring decisions follow input order. Older traces have the IDs
            // on their ordered write receipts; ambiguous receipts stay unresolved.
            const retained = call.scoring.decisions.filter((d) => d.action === "retained");
            const receipts = retained.length === call.scoring.persisted.length ? call.scoring.persisted : [];
            let write = 0;
            if (call.scoring.decisions.length === pending.length)
              call.scoring.decisions.forEach((d, i) => {
                if (d.action === "retained") {
                  const receipt = receipts[write++];
                  pending[i].sameAs = receipt?.profile.id || d.personId || pending[i].sameAs;
                }
              });
            if (pending.length)
              s.batches.push({ origin: { run: call.run_id, step: call.step }, arm: call.arm, pending });
          }
          s.scoringOnly = true;
        } else {
          const saved = (
            await db.query(
              "SELECT run_id,step,arm,query,retrieval FROM intelligence_calls WHERE run_id=ANY($1::uuid[]) AND retrieval IS NOT NULL ORDER BY started_at",
              [ids],
            )
          ).rows;
          const seen = new Set();
          for (const call of saved) {
            const sources = call.retrieval.sources.filter((src) => {
              const key = digest(JSON.stringify([src.url, src.text]));
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
            if (!sources.length && !call.retrieval.structured) continue;
            // Deep findings can cite previously seen URLs; retain their original context.
            s.batches.push({
              origin: { run: call.run_id, step: call.step },
              query: call.query,
              arm: call.arm,
              sources: call.retrieval.structured ? call.retrieval.sources : sources,
              structured: call.retrieval.structured,
            });
          }
        }
        if (!s.batches.length) throw error(400, "No compatible saved steps to replay.");
        loadReplayBatch(s);
        const row = await db.query(
          "INSERT INTO intelligence_runs(id,company_id,company,criteria,mode,cap,state) VALUES($1,$2,$3,$4,'replay',$5,$6) RETURNING *",
          [randomUUID(), first.company_id, first.company, first.criteria, micro((await budgets(db)).run), s],
        );
        return view(row.rows[0]);
      });
    },
    async history(id) {
      if (!uuid(id)) throw error(400, "Invalid run ID.");
      return (
        await pool.query(
          "SELECT step,provider,phase,arm,query,cached,cost::float8,estimated,usage,started_at,finished_at,error,retrieval,trace IS NOT NULL AS traced FROM intelligence_calls WHERE run_id=$1 ORDER BY step",
          [id],
        )
      ).rows;
    },
  };
}
module.exports = { createIntelligenceStore };
