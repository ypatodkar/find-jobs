const { acceptPeople, safeUrl, error } = require("./domain.cjs");
const { matchPerson, ambiguous, mergePerson } = require("./engine.cjs");
const { randomUUID } = require("node:crypto");

const stages = { rejected: "Jev", invalid: "validation", unresolved: "deduplication", limit: "validation" };
const selectDecision = `SELECT c.phase,c.step,c.trace,c.finished_at,r.id AS run_id,r.company_id,r.company
  FROM intelligence_calls c JOIN intelligence_runs r ON r.id=c.run_id`;

async function extractionFor(db, call) {
  if (call.phase === "extract") return call.trace;
  // A normal scoring step follows extraction. A scoring-only replay points to that extraction.
  const ref = call.trace.replayedFrom;
  const rows = (
    await db.query(
      `SELECT trace FROM intelligence_calls WHERE phase='extract' AND
      ((run_id=$1 AND step=$2) OR (run_id=$3 AND step=$4))
      ORDER BY (run_id=$1 AND step=$2) DESC LIMIT 1`,
      [call.run_id, call.step - 1, ref?.run || null, ref?.step ?? null],
    )
  ).rows;
  return rows[0]?.trace;
}
function snapshot(raw, sources, company, known) {
  if (!raw || typeof raw !== "object") return { evidence: [] };
  // Retain the validated fields even when the employment verdict excluded the person.
  const hasName = typeof raw.name === "string" && !!raw.name.trim();
  const [p] = acceptPeople(
    [
      {
        ...raw,
        name: hasName ? raw.name : "Unnamed candidate",
        employment: raw.employment === "incorrect" ? "uncertain" : raw.employment,
      },
    ],
    sources,
    company,
    known,
  );
  if (p && !hasName) p.name = null;
  if (p && raw.employment === "incorrect") p.employment = "incorrect";
  return p || { name: null, evidence: [] };
}
async function archiveCall(db, call) {
  const decisions = call.trace?.decisions || [];
  if (!decisions.some((d) => Object.hasOwn(stages, d.action))) return;
  const extraction = await extractionFor(db, call);
  const input = extraction?.request?.input ? JSON.parse(extraction.request.input) : {};
  const original = call.trace.reviewCandidate ? await rejection(db, call.trace.reviewCandidate) : null;
  const retained = extraction?.decisions?.filter((d) => d.action === "retained") || [];
  for (const [i, d] of decisions.entries()) {
    if (!Object.hasOwn(stages, d.action)) continue;
    const extracting = call.phase === "extract";
    const slot = d.inputIndex ?? i;
    const sourceIndex = extracting ? d.index : retained[slot]?.index;
    const raw = extraction?.structured?.people?.[sourceIndex] ?? original?.extracted_profile;
    const fallback = call.trace.request?.state?.candidates?.[slot];
    const normalized =
      d.profile ||
      (raw
        ? snapshot(raw, input.sources || [], call.company, input.knownPeople || [])
        : {
            name: d.name || fallback?.name,
            title: fallback?.title,
            location: fallback?.location,
            employment: fallback?.employment,
            employmentReason: fallback?.employmentReason,
            evidence: d.evidence || [],
            fieldSources: {},
          });
    const references = [raw?.evidence, raw?.attributes].filter(Array.isArray).flat();
    const cited = (input.sources || original?.evidence?.sources || []).filter(
      (src, index) =>
        safeUrl(src.url) &&
        (references.some((ref) => ref?.source === index) ||
          normalized.evidence?.some((e) => e.url === src.url)),
    );
    const evidence = {
      sources: cited,
      ...(cited.length ? {} : { contextSources: input.sources || original?.evidence?.contextSources || [] }),
      deepFindings: input.deepFindings || original?.evidence?.deepFindings || null,
      excerpts: normalized.evidence?.length ? normalized.evidence : d.evidence || [],
      classification: d.classification || null,
    };
    const urls = [
      ...new Set(
        [
          ...cited.map((s) => s.url),
          ...evidence.excerpts.map((e) => e.url),
          ...Object.values(normalized.fieldSources || {}).flat(),
        ].filter(safeUrl),
      ),
    ];
    const stage = d.action === "rejected" && extracting ? "OpenAI" : stages[d.action];
    await db.query(
      `INSERT INTO intelligence_rejected_candidates
      (company_id,run_id,step,decision_index,extracted_profile,profile,retrieval_provider,source_urls,evidence,
       rejection_stage,rejection_reason,relevance_score,confidence,rejected_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT(run_id,step,decision_index) DO NOTHING`,
      [
        call.company_id,
        call.run_id,
        call.step,
        i,
        JSON.stringify(raw ?? d.profile ?? fallback ?? normalized),
        normalized,
        original?.retrieval_provider || cited[0]?.provider || "exa",
        urls,
        evidence,
        stage,
        d.reason,
        d.classification?.relevanceScore ?? normalized.relevanceScore ?? null,
        d.classification?.confidence ?? normalized.confidence ?? null,
        call.finished_at,
      ],
    );
  }
}
async function backfillRejected(db) {
  const calls = await db.query(
    selectDecision +
      ` WHERE c.finished_at IS NOT NULL AND
    EXISTS (SELECT 1 FROM jsonb_array_elements(c.trace->'decisions') WITH ORDINALITY x(d,n)
    WHERE d->>'action' IN ('rejected','invalid','unresolved','limit') AND NOT EXISTS
      (SELECT 1 FROM intelligence_rejected_candidates a WHERE a.run_id=c.run_id AND a.step=c.step AND a.decision_index=x.n-1))
    ORDER BY c.started_at`,
  );
  for (const c of calls.rows) await archiveCall(db, c);
}
async function rejection(db, id) {
  const row = (
    await db.query(
      `SELECT a.*,r.company,r.criteria FROM intelligence_rejected_candidates a
    JOIN intelligence_runs r ON r.id=a.run_id WHERE a.id=$1`,
      [id],
    )
  ).rows[0];
  if (!row) throw error(404, "Rejected candidate not found.");
  return row;
}
async function reviews(db, id) {
  return (
    await db.query(
      `SELECT id,criteria,status,error,started_at,state->'assessment' AS assessment
    FROM intelligence_runs WHERE state ? 'reviewCandidate' AND state->>'reviewCandidate'=$1 ORDER BY started_at DESC`,
      [id],
    )
  ).rows;
}
async function approve(db, id, body) {
  const row = await rejection(db, id);
  if (row.accepted_person_id) return { personId: row.accepted_person_id };
  const candidate = { ...row.profile };
  const evaluation = (await reviews(db, id)).find((r) => r.status === "complete");
  if (evaluation?.assessment?.profile) {
    const reviewed = evaluation.assessment.profile;
    Object.assign(candidate, mergePerson(candidate, { ...reviewed, evidence: reviewed.evidence || [] }));
    candidate.sameAs = reviewed.sameAs || row.profile.sameAs;
  }
  if (!candidate.name && typeof body.name === "string") candidate.name = body.name.trim().slice(0, 200);
  if (!candidate.name) throw error(400, "A name is required for an accepted profile.");
  candidate.evidence ||= [];
  candidate.company = row.company.name;
  const records = (
    await db.query("SELECT id,profile FROM intelligence_people WHERE company_id=$1", [row.company_id])
  ).rows.map((r) => ({ ...r.profile, id: r.id }));
  const matched = matchPerson(records, candidate);
  if (matched === ambiguous && !body.personId)
    throw error(
      409,
      "Saved identity references point to different people. Select the correct directory profile before approving.",
    );
  let old = matched;
  if (body.personId) {
    old = records.find((p) => p.id === body.personId);
    if (!old) throw error(400, "Choose an existing person at this company.");
    if (matched === ambiguous) {
      const matching = records.filter((p) => matchPerson([p], candidate));
      if (!matching.some((p) => p.id === old.id))
        throw error(409, "Choose one of the profiles referenced by the evidence.");
      // Keep conflicting handles on their original directory records. The full extraction stays in the audit row.
      for (const field of ["linkedin", "github"]) {
        if (matching.some((p) => p.id !== old.id && matchPerson([p], { [field]: candidate[field] }))) {
          delete candidate[field];
          delete candidate.fieldSources?.[field];
        }
      }
    }
    if (matched && matched !== ambiguous && old.id !== matched.id)
      throw error(409, "The selected person conflicts with the saved profile identity.");
  } else if (!matched && records.some((p) => p.name?.trim().toLowerCase() === candidate.name.toLowerCase())) {
    throw error(409, "An existing profile may match. Select its identity before approving.");
  }
  // Human acceptance changes directory membership. Preserve the evidence verdict and existing verified fields.
  const personId = old?.id || randomUUID();
  const merged = old
    ? mergePerson(candidate, { ...old, evidence: old.evidence || [] })
    : mergePerson({}, candidate);
  merged.id = personId;
  await db.query(
    `INSERT INTO intelligence_people(id,company_id,profile) VALUES($1,$2,$3)
    ON CONFLICT(id) DO UPDATE SET profile=excluded.profile`,
    [personId, row.company_id, merged],
  );
  await db.query(
    "UPDATE intelligence_rejected_candidates SET accepted_person_id=$2,approved_at=now(),review_status='approved' WHERE id=$1",
    [id, personId],
  );
  return { personId };
}
module.exports = { archiveCall, backfillRejected, rejection, reviews, approve };
