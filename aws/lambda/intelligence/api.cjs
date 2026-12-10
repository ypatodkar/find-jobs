const { workspace } = require("./workspace.cjs");
const { createIntelligenceStore } = require("./store.cjs");
const { createDirectory } = require("./registry.cjs");
const { roles, normalize, error } = require("./domain.cjs");
function createIntelligenceApi(db, env) {
  const directory = createDirectory(env);
  return async (method, path, query, body) => {
    const store = createIntelligenceStore(db(), env);
    if (method === "GET" && path === "/workspace")
      return { ...(await workspace(db(), await directory(), store)), roles };
    const rejected = path.match(/^\/rejections\/([a-f0-9-]{36})(?:\/(approve|reevaluate))?$/i);
    if (rejected) {
      if (method === "GET" && !rejected[2]) return store.rejectedDetail(rejected[1]);
      if (method === "POST" && rejected[2] === "approve") return store.approve(rejected[1], body);
      if (method === "POST" && rejected[2] === "reevaluate") return store.reevaluate(rejected[1], body);
    }
    const profile = path.match(/^\/people\/([a-f0-9-]{36})$/i);
    if (method === "GET" && profile) {
      const person = (
        await db().query("SELECT profile FROM intelligence_people WHERE id::text=$1", [profile[1]])
      ).rows[0];
      if (!person) throw error(404, "Person not found.");
      return person.profile;
    }
    if (method === "PUT" && path === "/settings") return store.settings(body);
    if (method === "GET" && path === "/companies") {
      const name = normalize(query.get("name")),
        domain = normalize(query.get("domain"));
      const all = await directory();
      const saved = (
        await db().query(
          "SELECT DISTINCT ON (company_id) company FROM intelligence_runs WHERE lower(company->>'name')=$1 ORDER BY company_id,started_at DESC",
          [name],
        )
      ).rows.map((r) => r.company);
      const matches = saved.concat(
        all.filter(
          (c) =>
            normalize(c.name) === name &&
            !saved.some(
              (prior) =>
                prior.id === c.id ||
                (prior.id.startsWith("listed:") && normalize(prior.domain) === normalize(c.domain)),
            ),
        ),
      );
      const byDomain = domain ? matches.filter((c) => normalize(c.domain) === domain) : [];
      return { companies: byDomain.length ? byDomain : matches };
    }
    if ((method === "GET" && path === "/dashboard") || (method === "POST" && path === "/runs")) {
      const id = method === "GET" ? query.get("company") : body.company;
      if (typeof id !== "string" || id.length > 512) throw error(400, "Invalid company ID.");
      const company =
        (await directory()).find((c) => c.id === id) ||
        (
          await db().query(
            "SELECT company FROM intelligence_runs WHERE company_id=$1 ORDER BY started_at DESC LIMIT 1",
            [id],
          )
        ).rows[0]?.company;
      if (!company) throw error(404, "Company not found in the registry.");
      if (method === "POST") return store.start(company, body);
      return { ...(await store.dashboard(company)), roles };
    }
    const trace = path.match(/^\/runs\/([a-f0-9-]+)\/calls\/(\d+)$/i);
    if (trace && method === "GET") return store.trace(trace[1], Number(trace[2]));
    const run = path.match(/^\/runs\/([a-f0-9-]+)\/(step|history)$/i);
    if (run && method === "POST" && run[2] === "step") return store.step(run[1], body.version);
    if (run && method === "GET" && run[2] === "history") return store.history(run[1]);
    throw error(404, "Intelligence route not found.");
  };
}
module.exports = { createIntelligenceApi };
