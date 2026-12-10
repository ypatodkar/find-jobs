import { ArrowUpRight, BriefcaseBusiness, Globe, Mail, Code2, Link2 } from "lucide-react";
import { Table, TextAction, Pill } from "./Table.jsx";
import { money } from "../components/DiscoveryResults.jsx";
import {
  date,
  stamp,
  profiles,
  profileLabels,
  relevance,
  safeLink,
  status,
  duration,
  website,
  within,
  providers,
} from "./model.js";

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
const icons = { linkedin: BriefcaseBusiness, github: Code2, portfolio: Globe, email: Mail };
export function Contact({ p, k }) {
  const Icon = icons[k] || Link2,
    href = k === "email" ? (p.email ? "mailto:" + p.email : null) : safeLink(p[k]);
  return href ? (
    <a
      className="iw-contact"
      href={href}
      target={k === "email" ? undefined : "_blank"}
      rel="noreferrer"
      aria-label={profileLabels[k] + " for " + p.name}
      title={k === "email" ? p.email : profileLabels[k]}
    >
      <Icon size={15} />
      {k === "email" && p.email}
    </a>
  ) : null;
}
export function PeopleTable({ data, q, update }) {
  const rows = data.people;
  const filters = [
    companyFilter(data, rows),
    ...["location", "role", "seniority", "verification"].map((key) => ({
      key,
      label: {
        location: "Location",
        role: "Role",
        seniority: "Seniority",
        verification: "Employment verification",
      }[key],
      options: unique(rows.flatMap((p) => (key === "role" ? [p.role, p.title] : [p[key]]))),
    })),
    { key: "has", label: "Available profiles", options: profiles.map((p) => [p, profileLabels[p]]) },
  ];
  const scope = q.get("scope") || "all";
  const eligible = data.runs.filter(
    (r) => !r.reviewCandidate && r.mode !== "comparison" && r.status === "complete",
  );
  const latest = new Map();
  for (const r of eligible) if (!latest.has(r.companyId)) latest.set(r.companyId, r);
  const scopedRuns = scope === "latest" ? [...latest.values()] : data.runs.filter((r) => r.id === scope);
  const members = new Set(scopedRuns.flatMap((r) => r.members));
  const partial = scopedRuns.some((r) => r.saved === null);
  const cols = [
    {
      key: "name",
      label: "Name",
      render: (p) => <TextAction onClick={() => update({ person: p.id })}>{p.name}</TextAction>,
    },
    { key: "companyName", label: "Company" },
    { key: "title", label: "Position" },
    { key: "seniority", label: "Seniority" },
    { key: "location", label: "Location" },
    ...profiles.map((k) => ({
      key: k,
      label: profileLabels[k],
      render: (p) => (p[k] ? <Contact p={p} k={k} /> : null),
    })),
    { key: "verification", label: "Employment", render: (p) => tag(p.verification) },
    { key: "relevance", label: "Relevance", render: (p) => relevance(p.relevance) },
    { key: "lastSeen", label: "Last discovered", render: (p) => date(p.lastSeen) },
  ];
  return (
    <Table
      label="People"
      rows={rows}
      columns={cols}
      q={q}
      update={update}
      filters={filters}
      searchText={(p) => [p.name, p.companyName, p.title, p.location, p.email].join(" ")}
      matches={(p) =>
        (scope === "all" || members.has(p.id)) &&
        selected(q, "org", p.companyId) &&
        any(q, "role", (v) => p.role === v || p.title === v) &&
        ["location", "seniority", "verification"].every((k) => selected(q, k, p[k])) &&
        any(q, "has", (k) => !!p[k])
      }
    >
      <select
        className="iw-select"
        aria-label="People from run"
        value={scope}
        onChange={(e) => update({ scope: e.target.value, page: null })}
      >
        <option value="all">All historical results</option>
        <option value="latest">Latest completed run per company</option>
        {data.runs
          .filter((r) => !r.reviewCandidate && r.mode !== "comparison")
          .map((r) => (
            <option key={r.id} value={r.id}>
              {r.companyName} · {stamp(r.started)} · {r.id.slice(0, 6)}
            </option>
          ))}
      </select>
      {partial && (
        <p role="status" className="iw-muted">
          Some older runs did not record saved profile IDs. This view includes the recorded matches.
        </p>
      )}
    </Table>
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
