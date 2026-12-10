const { randomUUID } = require("node:crypto");
const { makeQuery, acceptPeople, identities } = require("./domain.cjs");

function initialState() {
  return { phase: "plan", arm: "standard", queries: [], found: [], sources: [], pending: [], comparison: {} };
}
const ambiguous = Symbol("ambiguous identity");
function matchPerson(records, candidate) {
  const keys = identities(candidate);
  const matching = records.filter(
    (p) =>
      (p.id && (p.id === candidate.sameAs || p.id === candidate.id)) ||
      identities(p).some((k) => keys.includes(k)),
  );
  return matching.length > 1 ? ambiguous : matching[0] || null;
}
function mergePerson(old, candidate) {
  const merged = { ...candidate, ...old };
  for (const [k, v] of Object.entries(candidate)) {
    if (v == null || ["id", "sameAs", "evidence", "fieldSources"].includes(k)) continue;
    merged[k] = Array.isArray(v) ? [...new Set([...(old[k] || []), ...v])] : v;
  }
  delete merged.sameAs;
  const evidence = new Map();
  for (const e of [...(old.evidence || []), ...candidate.evidence])
    evidence.set(JSON.stringify([e.url, e.quote]), e);
  merged.evidence = [...evidence.values()];
  merged.fieldSources = { ...old.fieldSources };
  for (const [key, urls] of Object.entries(candidate.fieldSources || {})) {
    merged.fieldSources[key] =
      Array.isArray(candidate[key]) || old[key] === candidate[key]
        ? [...new Set([...(old.fieldSources?.[key] || []), ...urls])]
        : urls;
  }
  merged.verifiedAt = merged.employment === "verified" ? candidate.verifiedAt || old.verifiedAt : null;
  return merged;
}
function loadReplayBatch(state) {
  const batch = state.batches.shift();
  if (!batch) {
    state.phase = "done";
    return;
  }
  Object.assign(state, batch, { phase: batch.pending ? "score" : "extract", next: null });
}
function afterBatch(run) {
  const s = run.state;
  if (run.mode === "replay") return loadReplayBatch(s);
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
function advance(run, result, decisions = []) {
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
      if (person.relevance === "no" && person.confidence >= 0.85 && person.evidence.length) {
        decisions.push({
          name: p.name,
          inputIndex: i,
          profile: person,
          action: "rejected",
          stage: "relevance",
          reason: person.relevanceReason,
          classification: result[i],
          evidence: p.evidence,
        });
        return;
      }
      if (person.relevance === "no") person.relevance = "unknown";
      const old = matchPerson(s.found, person);
      if (old === ambiguous) {
        (s.unresolved ||= []).push(person);
        decisions.push({
          name: p.name,
          inputIndex: i,
          profile: person,
          classification: result[i],
          action: "unresolved",
          reason: "Multiple existing identity references conflict.",
        });
        return;
      }
      if (!old && s.found.length >= run.criteria.people) {
        decisions.push({
          name: p.name,
          inputIndex: i,
          profile: person,
          classification: result[i],
          action: "limit",
          reason: "Configured people limit reached.",
        });
        return;
      }
      if (old) {
        person.id = old.id;
        Object.assign(old, mergePerson(old, person));
      } else {
        person.id = person.sameAs || randomUUID();
        s.found.push({ ...person });
      }
      decisions.push({
        name: p.name,
        inputIndex: i,
        action: "retained",
        personId: person.id,
        reason:
          person.relevance === "yes" ? "Relevant to the selected criteria." : "Relevance remains uncertain.",
        classification: result[i],
      });
      if (run.mode !== "comparison") {
        const saved = persist.findIndex((p) => p.id === person.id);
        if (saved < 0) persist.push(person);
        else persist[saved] = mergePerson(persist[saved], person);
      }
    });
    s.pending = [];
    afterBatch(run);
  } else {
    const canSearch =
      s.phase === "plan" || (run.mode === "discovery" && s.queries.length < run.criteria.searches);
    s.next = null;
    if (canSearch && result.next) {
      try {
        s.next = makeQuery(run.company, run.criteria, result.next);
      } catch (e) {
        if (s.phase === "plan") throw e;
        decisions.push({ action: "ignored follow-up", reason: e.message });
      }
    }
    if (s.phase === "plan") {
      s.query = s.next;
      s.phase = s.query ? "search" : "done";
    } else {
      s.pending = acceptPeople(result.people, s.sources, run.company, run.knownPeople, decisions);
      const reported = new Set(
        result.people.flatMap((p) => (Array.isArray(p?.evidence) ? p.evidence.map((e) => e?.source) : [])),
      );
      for (const entry of Array.isArray(result.skippedSources) ? result.skippedSources : []) {
        if (Number.isInteger(entry?.source) && s.sources[entry.source]) {
          reported.add(entry.source);
          decisions.push({
            action: "source skipped",
            url: s.sources[entry.source].url,
            reason: entry.reason,
          });
        }
      }
      s.sources.forEach((src, i) => {
        if (!reported.has(i))
          decisions.push({
            action: "source unaccounted for",
            url: src.url,
            reason: "OpenAI returned no candidate citation or skip explanation for this source.",
          });
      });
      if (s.pending.length) s.phase = "score";
      else afterBatch(run);
    }
  }
  return persist;
}
module.exports = { loadReplayBatch, ambiguous, initialState, matchPerson, mergePerson, advance };
