const { isDeepStrictEqual } = require("node:util");
const { randomUUID } = require("node:crypto");
const { digest, error, budgetSettings, criteria } = require("./domain.cjs");
const { ambiguous, initialState, matchPerson, mergePerson, advance } = require("./engine.cjs");
const { prepare, createProviders, envKey } = require("./providers.cjs");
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
async function savePeople(db, run, items) {
  if (!items.length) return;
  const { rows } = await db.query("SELECT id,profile FROM intelligence_people WHERE company_id=$1", [
    run.company_id,
  ]);
  const profiles = rows.map((r) => ({ ...r.profile, id: r.id }));
  for (const person of items) {
    const old = matchPerson(profiles, person);
    if (old === ambiguous) {
      (run.state.unresolved ||= []).push(person);
      continue;
    }
    const merged = mergePerson(old || {}, person);
    merged.id = old?.id || randomUUID();
    await db.query(
      "INSERT INTO intelligence_people(id,company_id,profile) VALUES ($1,$2,$3) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile",
      [merged.id, run.company_id, merged],
    );
    if (old) Object.assign(old, merged);
    else profiles.push(merged);
  }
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
          .filter(([, key]) => !env[key])
          .map(([name]) => name);
        if (missing.length)
          return stop("Configure server keys before discovery: " + missing.join(", ") + ".");
      }
      if (run.state.phase === "extract" && run.mode === "discovery") {
        const rows = (
          await db.query("SELECT id,profile FROM intelligence_people WHERE company_id=$1", [run.company_id])
        ).rows;
        const text = run.state.sources.map((s) => s.text.toLowerCase()).join(" ");
        run.knownPeople = rows
          .filter((r) => text.includes(r.profile.name.toLowerCase()))
          .slice(0, 30)
          .map(({ id, profile: p }) => ({
            id,
            name: p.name,
            title: p.title,
            location: p.location,
            linkedin: p.linkedin,
            github: p.github,
          }));
      }
      const operation = prepare(run);
      const key =
        operation.provider === "exa" ? digest(JSON.stringify([run.company_id, operation.body])) : null;
      let cached = null;
      if (key && !run.criteria.fresh && run.mode === "discovery") {
        cached = (
          await db.query(
            "SELECT retrieval FROM intelligence_calls WHERE cache_key=$1 AND retrieval IS NOT NULL AND NOT cached AND started_at>now()-interval '30 days' ORDER BY started_at DESC LIMIT 1",
            [key],
          )
        ).rows[0]?.retrieval;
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
        "INSERT INTO intelligence_calls(run_id,step,provider,phase,arm,query,cache_key,cached,cost) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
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
      people = [];
    try {
      result = cached ? { data: cached, cost: 0, usage: {}, estimated: false } : await execute(operation);
      people = advance(run, result.data);
    } catch (e) {
      message = e.status ? e.message : "The " + operation.provider + " response could not be processed.";
    }
    return transaction(pool, async (db) => {
      const current = (await db.query("SELECT * FROM intelligence_runs WHERE id=$1 FOR UPDATE", [id]))
        .rows[0];
      if (current.status !== "working" || current.version !== version) return view(current);
      const cost = result?.cost ?? operation.reserve;
      await db.query(
        "UPDATE intelligence_calls SET cost=$3,usage=$4,estimated=$5,retrieval=$6,error=$7,finished_at=now() WHERE run_id=$1 AND step=$2",
        [
          id,
          version,
          cost,
          result?.usage ?? {},
          result?.estimated ?? true,
          operation.provider === "exa" ? result?.data : null,
          message,
        ],
      );
      await savePeople(db, run, people);
      const status = message ? "stopped" : run.state.phase === "done" ? "complete" : "ready";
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
    async history(id) {
      if (!uuid(id)) throw error(400, "Invalid run ID.");
      return (
        await pool.query(
          "SELECT step,provider,phase,arm,query,cached,cost::float8,estimated,usage,started_at,finished_at,error,retrieval FROM intelligence_calls WHERE run_id=$1 ORDER BY step",
          [id],
        )
      ).rows;
    },
  };
}
module.exports = { createIntelligenceStore };
