import { ArrowUpRight } from "lucide-react";
import { Table, TextAction, Pill } from "./Table.jsx";
import { money } from "../components/DiscoveryResults.jsx";
import { date, stamp, status, duration, website, within, providers } from "./model.js";

export const siteLink = (c) =>
  website(c) ? (
    <a className="iw-site" href={website(c)} target="_blank" rel="noreferrer">
      {c.domain}
      <ArrowUpRight size={12} />
    </a>
  ) : null;
export function CompanyName({ c, open }) {
  return (
    <span className="iw-identity">
      <span className="iw-monogram" aria-hidden="true">
        {c.name.slice(0, 1).toUpperCase()}
      </span>
      <span>
        <TextAction onClick={() => open(c)}>{c.name}</TextAction>
        {siteLink(c)}
      </span>
    </span>
  );
}
const unique = (vals) => [...new Set(vals.filter(Boolean))].sort((a, b) => a.localeCompare(b));
const periods = [
  ["7", "Past 7 days"],
  ["30", "Past 30 days"],
  ["90", "Past 90 days"],
];
const any = (q, key, test) => !q.has(key) || q.getAll(key).some(test);
const selected = (q, key, v) => any(q, key, (x) => x === v);
const companyFilter = (data, rows) => ({
  key: "org",
  label: "Company",
  options: unique(rows.map((p) => p.companyId)).map((id) => [id, data.byId.get(id)?.name || id]),
});
export const tone = (s) =>
  ["Verified", "Relevant", "Complete", "Enriched"].includes(s)
    ? "good"
    : ["Uncertain", "Running", "Ready", "No evidence"].includes(s)
      ? "pending"
      : ["Stopped", "No current employment"].includes(s)
        ? "bad"
        : "neutral";
export const tag = (s) => <Pill tone={tone(s)}>{s}</Pill>;
export function Companies({ data, q, update }) {
  const filters = [
    {
      key: "state",
      label: "Enrichment",
      options: ["Enriched", "Not enriched", "Failed or stopped", "Incomplete"],
    },
    {
      key: "size",
      label: "Employee count",
      options: unique(data.companies.map((c) => String(c.size || c.staffCount || "Unknown"))),
    },
    { key: "when", label: "Last enrichment", options: periods },
  ];
  const open = (c) => update({ company: c.id, tab: null });
  const columns = [
    { key: "name", label: "Company / website", render: (c) => <CompanyName c={c} open={open} /> },
    {
      key: "staffCount",
      label: "Employees",
      value: (c) => c.staffCount ?? c.size,
      render: (c) => c.staffCount?.toLocaleString() || c.size,
    },
    { key: "jobs", label: "Open jobs" },
    { key: "status", label: "Enrichment", render: (c) => tag(c.status) },
    { key: "people", label: "People", value: (c) => c.people.length },
    { key: "runs", label: "Runs", value: (c) => c.runs.length },
    { key: "last", label: "Last enriched", render: (c) => date(c.last) },
    { key: "cost", label: "Discovery cost", render: (c) => money(c.cost) },
    {
      key: "open",
      label: "Actions",
      noSort: true,
      render: (c) => <TextAction onClick={() => open(c)}>Open</TextAction>,
    },
  ];
  return (
    <Table
      label="Companies"
      rows={data.companies}
      columns={columns}
      q={q}
      update={update}
      filters={filters}
      searchText={(c) => c.name + " " + (c.domain || "")}
      matches={(c) =>
        any(q, "state", (v) =>
          v === "Enriched"
            ? c.enriched
            : v === "Not enriched"
              ? !c.enriched
              : v === "Incomplete"
                ? c.runs.some((r) => ["ready", "working"].includes(r.status))
                : c.runs.some((r) => r.status === "stopped"),
        ) &&
        selected(q, "size", String(c.size || c.staffCount || "Unknown")) &&
        any(q, "when", (v) => within(c.last, v)) &&
        (!q.has("registry") || !c.archived)
      }
    />
  );
}
export function Runs({ data, q, update }) {
  const columns = [
    {
      key: "companyName",
      label: "Company",
      render: (r) => <TextAction onClick={() => update({ run: r.id })}>{r.companyName}</TextAction>,
    },
    { key: "started", label: "Started", render: (r) => stamp(r.started) },
    { key: "status", label: "Status", render: (r) => tag(status(r.status)) },
    {
      key: "roles",
      label: "Roles",
      value: (r) => r.criteria.roles.join(", "),
      render: (r) => <span className="iw-wrap">{r.criteria.roles.join(", ")}</span>,
    },
    { key: "location", label: "Location", value: (r) => r.criteria.location || "Any" },
    ...Object.entries({
      searches: "Searches",
      retrieved: "Retrieved",
      extracted: "Extracted",
      accepted: "Accepted",
      rejected: "Rejected",
      saved: "People saved",
    }).map(([key, label]) => ({ key, label })),
    {
      key: "duration",
      label: "Elapsed",
      value: (r) => new Date(r.updated) - new Date(r.started),
      render: duration,
    },
    { key: "cost", label: "Cost", render: (r) => money(r.cost) },
  ];
  return (
    <Table
      label="Runs"
      rows={data.runs}
      columns={columns}
      defaultSort="-started"
      q={q}
      update={update}
      filters={[
        companyFilter(data, data.runs),
        {
          key: "status",
          label: "Status",
          options: ["complete", "stopped", "ready", "working"].map((s) => [s, status(s)]),
        },
        { key: "when", label: "Run date", options: periods },
        { key: "provider", label: "Provider", options: Object.entries(providers) },
      ]}
      matches={(r) =>
        selected(q, "org", r.companyId) &&
        selected(q, "status", r.status) &&
        any(q, "when", (v) => within(r.started, v)) &&
        any(q, "provider", (v) => r.providers.includes(v))
      }
      searchText={(r) =>
        [r.companyName, r.id, r.criteria.roles.join(" "), r.criteria.location, r.mode].join(" ")
      }
    />
  );
}
