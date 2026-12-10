import { ArrowRight, Building2, Users, History, Layers3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { money } from "../components/DiscoveryResults.jsx";
import { monthUTC, date, stamp, providers, status } from "./model.js";
import { CompanyName, tag } from "./Directories.jsx";
import { Table, TextAction } from "./Table.jsx";
export const monthly = (rows, month) =>
  Object.keys(providers).map((provider) => {
    const matches = rows.filter((r) => r.month === month && r.provider === provider);
    return {
      provider,
      cost: matches.reduce((n, r) => n + r.cost, 0),
      calls: matches.reduce((n, r) => n + r.calls, 0),
      hits: matches.reduce((n, r) => n + r.hits, 0),
    };
  });
function Meter({ spent, limit }) {
  const pct = limit ? (100 * spent) / (limit * 1e6) : 0;
  return (
    <span className="iw-meter">
      <span style={{ width: Math.min(100, pct) + "%" }} />
    </span>
  );
}
function Box({ title, action, onAction, children }) {
  return (
    <section className="iw-box">
      <div className="iw-boxhead">
        <h2>{title}</h2>
        {action && (
          <Button variant="ghost" size="sm" onClick={onAction}>
            {action}
            <ArrowRight />
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}
export function Overview({ data, go }) {
  const enriched = data.companies
    .filter((c) => c.enriched)
    .sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
  const metrics = [
    [
      "Registry companies",
      data.companies.filter((c) => !c.archived).length,
      Building2,
      "companies",
      { registry: "1" },
    ],
    ["Enriched companies", enriched.length, Layers3, "companies", { state: "Enriched" }],
    ["Discovered people", data.people.length, Users, "people", {}],
    ["Discovery runs", data.runs.length, History, "runs", {}],
  ];
  return (
    <div className="iw-overview">
      <div className="iw-metrics">
        {metrics.map(([name, n, Icon, view, query]) => (
          <button key={name} onClick={() => go(view, query)}>
            <span>
              <Icon size={16} />
              {name}
            </span>
            <strong>{n.toLocaleString()}</strong>
          </button>
        ))}
      </div>
      <div className="iw-overgrid">
        <div className="iw-overcol">
          <Box
            title="Recently enriched"
            action="Companies"
            onAction={() => go("companies", { state: "Enriched" })}
          >
            {enriched.slice(0, 6).map((c) => (
              <div className="iw-listrow" key={c.id}>
                <CompanyName c={c} open={() => go("companies", { company: c.id })} />
                <span>
                  {c.people.length} people
                  <br />
                  <small>{date(c.last)}</small>
                </span>
              </div>
            ))}
            {!enriched.length && <p className="iw-empty">No companies enriched yet.</p>}
          </Box>
          <Box title="Provider spend this month" action="Usage" onAction={() => go("usage")}>
            {monthly(data.activity, monthUTC()).map((r) => (
              <div key={r.provider} className="iw-listrow">
                <span>{providers[r.provider]}</span>
                <Meter spent={r.cost} limit={data.budgets[r.provider]} />
                <strong>{money(r.cost)}</strong>
              </div>
            ))}
          </Box>
        </div>
        <div className="iw-overcol">
          {" "}
          <Box title="Recent discovery activity" action="Run history" onAction={() => go("runs")}>
            {data.runs.slice(0, 6).map((r) => (
              <button className="iw-listrow iw-activity" key={r.id} onClick={() => go("runs", { run: r.id })}>
                <span>
                  <strong>{r.companyName}</strong>
                  <small>
                    {r.mode} · {stamp(r.started)}
                  </small>
                </span>
                {tag(status(r.status))}
              </button>
            ))}
            {!data.runs.length && <p className="iw-empty">No discovery runs yet.</p>}
          </Box>
          <Box title="Run outcomes">
            {[
              ["Successful", "complete"],
              ["Failed or stopped", "stopped"],
              ["Ready", "ready"],
              ["Running", "working"],
            ].map(([label, s]) => (
              <button key={s} className="iw-listrow iw-activity" onClick={() => go("runs", { status: s })}>
                <span>{label}</span>
                <strong>{data.runs.filter((r) => r.status === s).length}</strong>
              </button>
            ))}
          </Box>
        </div>
      </div>
    </div>
  );
}
export function Usage({ data, q, update, go }) {
  const month = q.get("month") || monthUTC(),
    months = [...new Set([monthUTC(), ...data.activity.map((r) => r.month)])].sort().reverse();
  const rows = data.activity
    .filter((r) => r.month === month)
    .map((r) => ({
      ...r,
      id: r.companyId + "-" + r.provider,
      companyName: data.byId.get(r.companyId)?.name || r.companyId,
    }));
  return (
    <div className="space-y-4">
      <div className="iw-tools iw-free">
        <label>
          Billing month (UTC){" "}
          <select
            className="iw-select"
            value={month}
            onChange={(e) => update({ month: e.target.value, page: null })}
          >
            {months.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <TextAction onClick={() => go("settings")}>Manage budgets</TextAction>
      </div>
      <div className="iw-usagegrid">
        {monthly(data.activity, month).map((r) => (
          <section key={r.provider} className="iw-box">
            <h2>{providers[r.provider]}</h2>
            <strong className="iw-amount">{money(r.cost)}</strong>
            <Meter spent={r.cost} limit={data.budgets[r.provider]} />
            <p className="iw-muted">
              {data.budgets[r.provider]
                ? Math.round((100 * r.cost) / (data.budgets[r.provider] * 1e6)) + "% of "
                : ""}
              {money(data.budgets[r.provider] * 1e6)} current monthly limit
            </p>
            <div className="iw-split">
              <span>{r.calls} provider calls</span>
              <span>{r.hits} cache hits</span>
            </div>
          </section>
        ))}
      </div>
      <h2 className="iw-subtitle">Costs by company and provider</h2>
      <Table
        label="Usage"
        rows={rows}
        defaultSort="-cost"
        q={q}
        update={update}
        searchText={(r) => r.companyName + " " + r.provider}
        columns={[
          {
            key: "companyName",
            label: "Company",
            render: (r) => (
              <TextAction onClick={() => go("companies", { company: r.companyId })}>
                {r.companyName}
              </TextAction>
            ),
          },
          { key: "provider", label: "Provider", render: (r) => providers[r.provider] },
          { key: "calls", label: "Provider calls" },
          { key: "hits", label: "Cache hits" },
          { key: "cost", label: "Recorded cost", render: (r) => money(r.cost) },
        ]}
      />
      <p className="iw-muted">Recorded spending includes estimated charges and outstanding reservations.</p>
    </div>
  );
}
