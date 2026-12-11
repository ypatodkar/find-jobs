import { useEffect, useState } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { PeopleRoster } from "./PeopleRoster.jsx";
import { Drawer } from "./Details.jsx";
import { TextAction, Table } from "./Table.jsx";
import { api, safeLink, stamp } from "./model.js";

function RejectedTable({ data, q, update }) {
  const rows = data.rejections || [];
  const controls = [
    ["companyId", "Company", (r) => [[r.companyId, r.company]]],
    ["role", "Role", (r) => [r.role, r.title].filter(Boolean).map((v) => [v, v])],
    ["reason", "Rejection reason", (r) => [[r.reason, r.reason]]],
    ["runId", "Discovery run", (r) => [[r.runId, r.company + " · " + r.runId]]],
    ["status", "Review status", (r) => [[r.status, r.status]]],
  ];
  return (
    <Table
      label="Rejected candidates"
      rows={rows}
      q={q}
      update={update}
      defaultSort="-rejected"
      filters={controls.map(([key, label, values]) => ({
        key,
        label,
        options: [...new Map(rows.flatMap(values))].sort((a, b) => a[1].localeCompare(b[1])),
      }))}
      matches={(r) =>
        controls.every(([key, , values]) => !q.has(key) || values(r).some(([v]) => q.getAll(key).includes(v)))
      }
      searchText={(r) => [r.name, r.company, r.title, r.role, r.stage, r.reason, r.runId, r.status].join(" ")}
      columns={[
        {
          key: "name",
          label: "Candidate",
          render: (r) => (
            <TextAction onClick={() => update({ rejection: r.id })}>
              {r.name || "Unnamed candidate"}
            </TextAction>
          ),
        },
        { key: "company", label: "Company" },
        { key: "title", label: "Position" },
        { key: "stage", label: "Rejected by" },
        { key: "reason", label: "Reason", render: (r) => <span className="iw-wrap">{r.reason}</span> },
        { key: "status", label: "Review status" },
        { key: "rejected", label: "Rejected", render: (r) => stamp(r.rejected) },
      ]}
    />
  );
}
function Review({ id, data, update, refresh, execute, busy }) {
  const [row, setRow] = useState(null),
    [err, setErr] = useState(""),
    [saving, save] = useState(false),
    [role, setRole] = useState(""),
    [person, setPerson] = useState(""),
    [name, setName] = useState(""),
    [version, reload] = useState(0);
  const path = "/rejections/" + id;
  useEffect(() => {
    let active = true;
    api(path)
      .then((r) => {
        if (active) setRow(r);
      })
      .catch((e) => {
        if (active) setErr(e.message);
      });
    return () => {
      active = false;
    };
  }, [path, version, busy]);
  async function action(type) {
    if (saving || busy) return;
    save(true);
    setErr("");
    try {
      if (type === "approve") {
        await api(path + "/approve", "POST", { personId: person || undefined, name });
        await refresh();
      } else {
        const run = await api(path + "/reevaluate", "POST", {
          id: crypto.randomUUID(),
          ...(role ? { roles: [role] } : {}),
        });
        await execute(data.byId.get(row.company_id), run.mode, null, run);
      }
      reload((v) => v + 1);
    } catch (e) {
      setErr(e.message);
    } finally {
      save(false);
    }
  }
  const disabled = saving || busy;
  return (
    <Drawer
      title={row?.profile.name || "Rejected candidate"}
      description={row && [row.company.name, row.profile.title].filter(Boolean).join(" · ")}
      onClose={() => update({ rejection: null })}
    >
      {err && <p role="alert">{err}</p>}
      {!row && !err && <p role="status">Loading candidate…</p>}
      {row && (
        <div className="grid gap-5">
          <section>
            <h3>Original decision</h3>
            <p>
              {row.rejection_stage} · {stamp(row.rejected_at)} · {row.review_status}
            </p>
            <p>{row.rejection_reason}</p>
            <p>
              Search criteria · {row.criteria.roles.join(", ")}
              {row.criteria.location && " · " + row.criteria.location}
            </p>
            <p>Retrieval provider · {row.retrieval_provider}</p>
            {(row.relevance_score != null || row.confidence != null) && (
              <p>
                Relevance score {row.relevance_score ?? "unavailable"} · Confidence{" "}
                {row.confidence ?? "unavailable"}
              </p>
            )}
            <TextAction onClick={() => update({ rejection: null, run: row.run_id })}>
              Inspect original run
            </TextAction>
          </section>
          <section>
            <h3>Supporting evidence</h3>
            {(row.evidence.excerpts || []).map((e, i) => (
              <blockquote key={i}>{e.quote}</blockquote>
            ))}
            {row.source_urls.map(
              (url) =>
                safeLink(url) && (
                  <div key={url}>
                    <a className="iw-link break-all" href={url} target="_blank" rel="noreferrer">
                      {url}
                    </a>
                  </div>
                ),
            )}
            {!row.source_urls.length && <p>No source citation was recorded.</p>}
            <details>
              <summary>Saved source content</summary>
              <pre className="whitespace-pre-wrap break-all">{JSON.stringify(row.evidence, null, 2)}</pre>
            </details>
            <details>
              <summary>Original extracted profile</summary>
              <pre className="whitespace-pre-wrap break-all">
                {JSON.stringify(row.extracted_profile, null, 2)}
              </pre>
            </details>
          </section>
          <section className="grid gap-2">
            <h3>Re-evaluate saved evidence</h3>
            <label>
              Review criteria{" "}
              <select className="iw-select" value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">Original roles and location</option>
                {data.roles.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <small>
              Uses stored evidence. Model scoring or extraction counts toward your budgets. Retrieval costs
              $0.
            </small>
            <Button variant="outline" disabled={disabled} onClick={() => action("reevaluate")}>
              Re-evaluate
            </Button>
            {row.reviews.map((r) => (
              <div key={r.id}>
                <TextAction onClick={() => update({ rejection: null, run: r.id })}>
                  {stamp(r.started_at)} · {r.criteria.roles.join(", ")}
                </TextAction>
                <p>
                  {r.assessment?.verdict || r.status} · {r.assessment?.reason || r.error}
                </p>
              </div>
            ))}
          </section>
          <section className="grid gap-2">
            <h3>Directory approval</h3>
            {row.accepted_person_id ? (
              <TextAction onClick={() => update({ rejection: null, person: row.accepted_person_id })}>
                View approved person
              </TextAction>
            ) : (
              <>
                {!row.profile.name && (
                  <label>
                    Candidate name{" "}
                    <input className="iw-select" value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                )}
                <label>
                  Directory profile{" "}
                  <select className="iw-select" value={person} onChange={(e) => setPerson(e.target.value)}>
                    <option value="">Match saved identity or create a person</option>
                    {data.people
                      .filter((p) => p.companyId === row.company_id)
                      .map((p) => (
                        <option value={p.id} key={p.id}>
                          {p.name} · {p.title || p.id}
                        </option>
                      ))}
                  </select>
                </label>
                <Button disabled={disabled} onClick={() => action("approve")}>
                  Approve candidate
                </Button>
              </>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
export function PeopleDirectory(props) {
  const { q, update } = props;
  return (
    <>
      <Tabs
        value={q.get("list") === "rejected" ? "rejected" : "accepted"}
        onValueChange={(v) => {
          const reset = Object.fromEntries([...q.keys()].filter((k) => k !== "view").map((k) => [k, null]));
          update({ ...reset, list: v === "rejected" ? v : null });
        }}
      >
        <TabsList aria-label="People directory">
          <TabsTrigger value="accepted">Accepted People</TabsTrigger>
          <TabsTrigger value="rejected">Rejected Candidates</TabsTrigger>
        </TabsList>
        <TabsContent value="accepted">
          <PeopleRoster data={props.data} q={q} update={update} open={(id) => update({ person: id })} />
        </TabsContent>
        <TabsContent value="rejected">
          <RejectedTable {...props} />
        </TabsContent>
      </Tabs>
      {q.get("rejection") && <Review key={q.get("rejection")} id={q.get("rejection")} {...props} />}
    </>
  );
}
