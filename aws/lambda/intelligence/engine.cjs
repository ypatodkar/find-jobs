const { makeQuery, acceptPeople, identities, normalize, fieldNames } = require("./domain.cjs");

function initialState() {
  return { phase: "plan", arm: "standard", queries: [], found: [], sources: [], pending: [], comparison: {} };
}
const ambiguous = Symbol("ambiguous identity");
function matchPerson(records, candidate) {
  const keys = identities(candidate);
  const matching = records.filter((p) =>
    identities(p).some(
      (k) => keys.includes(k) && (!k.startsWith("email:") || normalize(p.name) === normalize(candidate.name)),
    ),
  );
  // Same-name evidence on another site can corroborate an identity if the title
  // also agrees and there is no conflicting professional account.
  const named = records.filter(
    (p) =>
      normalize(p.name) === normalize(candidate.name) && normalize(p.title) === normalize(candidate.title),
  );
  const resolved = named.filter((p) => p.id && p.id === candidate.sameAs);
  const pool = matching.length ? matching : resolved;
  const compatible = pool.filter((p) =>
    ["linkedin", "github"].every(
      (k) =>
        !p[k] ||
        !candidate[k] ||
        identities(p).find((v) => v.startsWith(k + ":")) === keys.find((v) => v.startsWith(k + ":")),
    ),
  );
  if (compatible.length > 1) return ambiguous;
  return compatible[0] || null;
}
function mergePerson(old, candidate) {
  const merged = { ...candidate, ...old };
  delete merged.sameAs;
  for (const [k, v] of Object.entries(candidate)) {
    if (v == null || k === "evidence" || k === "id" || k === "sameAs") continue;
    merged[k] = Array.isArray(v) ? [...new Set([...(old[k] || []), ...v])] : v;
  }
  const evidence = new Map();
  for (const e of [...(old.evidence || []), ...candidate.evidence])
    evidence.set(JSON.stringify([e.url, e.quote]), e);
  merged.evidence = [...evidence.values()];
  const key = normalize(merged.title);
  const employment = merged.evidence.filter((e) =>
    [key, normalize(merged.company), normalize(merged.name)].every((s) => normalize(e.quote).includes(s)),
  );
  merged.verifiedAt =
    new Set(employment.map((e) => new URL(e.url).hostname.replace(/^www\./, ""))).size > 1
      ? new Date().toISOString()
      : null;
  merged.corroboratedFields = {};
  for (const field of fieldNames) {
    if (!merged[field]) continue;
    const values = [].concat(merged[field]);
    const corroborated = values.every((value) => {
      const sources = merged.evidence.filter(
        (e) =>
          (field !== "email" || e.publicExcerpt) &&
          (e.url === value || normalize(e.quote).includes(normalize(value))),
      );
      return new Set(sources.map((e) => new URL(e.url).hostname.replace(/^www\./, ""))).size > 1;
    });
    if (corroborated) merged.corroboratedFields[field] = new Date().toISOString();
  }
  return merged;
}
function afterBatch(run) {
  const s = run.state;
  if (run.mode === "comparison") {
    s.comparison[s.arm] = {
      people: s.found.map((p) => ({ name: p.name, title: p.title, relevance: p.relevance })),
      sources: s.sources.length,
    };
    if (s.arm === "standard") {
      s.arm = "deep";
      s.phase = "search";
      s.sources = [];
      s.structured = null;
      s.found = [];
      return;
    }
  } else if (
    s.next &&
    s.found.length < run.criteria.people &&
    s.queries.length < run.criteria.searches &&
    !s.queries.includes(s.next)
  ) {
    s.query = s.next;
    s.phase = "search";
    return;
  }
  s.phase = "done";
}
function advance(run, result) {
  const s = run.state;
  let persist = [];
  if (s.phase === "search") {
    s.sources = result.sources;
    s.structured = result.structured;
    s.queries.push(s.query);
    s.phase = "extract";
  } else if (s.phase === "score") {
    s.pending.forEach((p, i) => {
      const person = { ...p, ...result[i] };
      if (person.relevance === "no") return;
      const old = matchPerson(s.found, person);
      if (old === ambiguous) {
        (s.unresolved ||= []).push(person);
        return;
      }
      if (old) Object.assign(old, mergePerson(old, person));
      else if (s.found.length < run.criteria.people) s.found.push(person);
      else return;
      if (run.mode === "discovery") persist.push(person);
    });
    s.pending = [];
    afterBatch(run);
  } else {
    const canSearch =
      s.phase === "plan" || (run.mode === "discovery" && s.queries.length < run.criteria.searches);
    s.next = canSearch && result.next ? makeQuery(run.company, run.criteria, result.next) : null;
    if (s.phase === "plan") {
      s.query = s.next;
      s.phase = s.query ? "search" : "done";
    } else {
      s.pending = acceptPeople(result.people, s.sources, run.company, run.knownPeople).slice(
        0,
        run.criteria.people,
      );
      if (s.pending.length) s.phase = "score";
      else afterBatch(run);
    }
  }
  return persist;
}
module.exports = { ambiguous, initialState, matchPerson, mergePerson, advance };
