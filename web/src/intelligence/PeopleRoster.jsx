import {
  ArrowDownUp,
  ArrowUpRight,
  BadgeCheck,
  BriefcaseBusiness,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Code2,
  Filter as FilterIcon,
  Globe,
  Mail,
  MapPin,
  Search,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Filter } from "./Table.jsx";
import { date, profileLabels, profiles, relevance, safeLink, stamp } from "./model.js";

const contacts = { linkedin: BriefcaseBusiness, github: Code2, portfolio: Globe, email: Mail };
const coverage = [
  { key: "all", label: "All people", icon: Users, match: () => true },
  { key: "linkedin", label: "With LinkedIn", icon: BriefcaseBusiness, match: (p) => !!safeLink(p.linkedin) },
  { key: "email", label: "With work email", icon: Mail, match: (p) => !!p.email },
];
const sortLabels = {
  name: "Name",
  companyName: "Company",
  title: "Position",
  seniority: "Seniority",
  location: "Location",
  verification: "Employment",
  relevance: "Relevance",
  lastSeen: "Last discovered",
  ...profileLabels,
};
const unique = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));

function PersonRow({ p, company, open }) {
  const initials = (p.name || "").trim().split(/\s+/);
  const verified = p.verification === "Verified";
  const StatusIcon = verified ? BadgeCheck : CircleHelp;
  const links = profiles.filter((k) => (k === "email" ? p.email : safeLink(p[k])));
  return (
    <li className="iw-personrow">
      <div className="iw-personavatar" aria-hidden="true">
        {[initials[0], ...(initials.length > 1 ? initials.slice(-1) : [])]
          .map((x) => Array.from(x)[0])
          .join("")
          .toUpperCase()}
      </div>
      <div className="iw-personmain">
        <div className="iw-personline">
          <button type="button" data-person-id={p.id} className="iw-personname" onClick={() => open(p.id)}>
            {p.name}
          </button>
          <span className="iw-employment" data-verified={verified}>
            <StatusIcon size={13} aria-hidden="true" />
            {verified
              ? "Employment verified"
              : p.verification === "Uncertain"
                ? "Employment uncertain"
                : p.verification}
          </span>
        </div>
        <p className="iw-personjob">
          {[p.title || p.role, !company && p.companyName].filter(Boolean).join(" · ")}
        </p>
        <div className="iw-personmeta">
          {p.location && (
            <span>
              <MapPin size={12} aria-hidden="true" />
              {p.location}
            </span>
          )}
          {!company && p.seniority && <span>{p.seniority}</span>}
          {!company && p.relevance && <span>{relevance(p.relevance)}</span>}
          {!company && p.lastSeen && <span>Seen {date(p.lastSeen)}</span>}
        </div>
        {links.length > 0 && (
          <div className="iw-personcontacts">
            {links.map((k) => {
              const Icon = contacts[k];
              return (
                <a
                  key={k}
                  href={k === "email" ? "mailto:" + p.email : safeLink(p[k])}
                  target={k === "email" ? undefined : "_blank"}
                  rel="noreferrer"
                  aria-label={
                    profileLabels[k] +
                    " for " +
                    p.name +
                    (k === "email" ? ": " + p.email : " (opens in a new tab)")
                  }
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{k === "email" ? p.email : profileLabels[k]}</span>
                  {k !== "email" && <ArrowUpRight size={11} aria-hidden="true" />}
                </a>
              );
            })}
          </div>
        )}
      </div>
    </li>
  );
}

export function PeopleRoster({ data, company, q, update, open, emptyText }) {
  const rows = company ? company.people : data.people;
  const eligible = data.runs.filter((r) => !r.reviewCandidate && r.mode !== "comparison");
  const scope = q.get("scope") || "all";
  const latest = new Map();
  for (const r of eligible)
    if (r.status === "complete" && !latest.has(r.companyId)) latest.set(r.companyId, r);
  const rs = scope === "latest" ? [...latest.values()] : eligible.filter((r) => r.id === scope);
  const members = new Set(rs.flatMap((r) => r.members));
  const fields = [
    ...(!company
      ? [
          {
            key: "org",
            label: "Company",
            options: unique(rows.map((p) => p.companyId)).map((id) => [id, data.byId.get(id)?.name || id]),
          },
        ]
      : []),
    ...[
      ["role", "Role"],
      ["location", "Location"],
      ["verification", "Employment"],
      ["seniority", "Seniority"],
    ].map(([key, label]) => ({
      key,
      label,
      options: unique(rows.flatMap((p) => (key === "role" ? [p.role, p.title] : [p[key]]))),
    })),
    {
      key: "has",
      label: "Contact details",
      options: [...profiles.map((k) => [k, profileLabels[k]]), ["missing-email", "Missing work email"]],
    },
  ];
  const term = (q.get("q") || "").trim().toLowerCase();
  const selected = fields.flatMap((f) =>
    q
      .getAll(f.key)
      .map((value) => ({
        key: f.key,
        value,
        label: f.options.find((v) => Array.isArray(v) && v[0] === value)?.[1] || value,
      })),
  );
  const scoped = rows.filter(
    (p) =>
      (company || scope === "all" || members.has(p.id)) &&
      (!term ||
        [p.name, p.title, p.role, p.companyName, p.location, p.email]
          .join(" ")
          .toLowerCase()
          .includes(term)) &&
      fields.every(
        ({ key }) =>
          !q.has(key) ||
          q
            .getAll(key)
            .some((v) =>
              key === "has"
                ? v === "missing-email"
                  ? !p.email
                  : !!p[v]
                : key === "org"
                  ? p.companyId === v
                  : key === "role"
                    ? p.role === v || p.title === v
                    : p[key] === v,
            ),
      ),
  );
  const segment = coverage.find((s) => s.key === q.get("coverage")) || coverage[0];
  const filtered = scoped.filter(segment.match);
  const sort = q.get("sort") || "name",
    desc = sort.startsWith("-");
  const column = sort.replace(/^-/, "");
  const sortKey = Object.hasOwn(sortLabels, column) ? column : "name";
  filtered.sort((a, b) => {
    const x = a[sortKey],
      y = b[sortKey];
    if (x == null && y != null) return 1;
    if (x != null && y == null) return -1;
    return (
      (desc ? -1 : 1) * String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true }) ||
      a.name.localeCompare(b.name)
    );
  });
  const pageSize = 25,
    pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(q.get("page"))) || 1)),
    offset = (page - 1) * pageSize;
  const change = (patch) => update({ ...patch, page: null }, true);
  function reset() {
    change(Object.fromEntries(["q", "coverage", "scope", ...fields.map((f) => f.key)].map((k) => [k, null])));
  }
  if (!rows.length)
    return (
      <div className="iw-rosterempty">
        <Users size={22} aria-hidden="true" />
        <h3>No saved people yet</h3>
        <p>{emptyText || "People appear here when a company discovery run saves matching profiles."}</p>
      </div>
    );
  return (
    <section
      className="iw-roster"
      aria-label={company ? "People at " + company.name : "People directory results"}
    >
      <div className="iw-coveragebar" role="group" aria-label="Profile coverage">
        {coverage.map(({ key, label, icon: Icon, match }) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === segment.key}
            onClick={() => change({ coverage: key === "all" ? null : key })}
          >
            <span>
              <Icon size={14} aria-hidden="true" />
              {label}
            </span>
            <strong>{scoped.filter(match).length.toLocaleString()}</strong>
          </button>
        ))}
      </div>
      <div className="iw-rostertools">
        <label className="iw-rostersearch">
          <Search size={15} aria-hidden="true" />
          <Input
            type="search"
            aria-label="Search people"
            placeholder="Search name or role…"
            value={q.get("q") || ""}
            onChange={(e) => change({ q: e.target.value })}
          />
        </label>
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" aria-label="Filters">
              <FilterIcon />
              Filters{selected.length > 0 && " (" + selected.length + ")"}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="max-h-[65dvh] w-72 overflow-y-auto space-y-4 text-sm">
            {fields
              .filter((f) => f.options.length)
              .map((f) => (
                <Filter
                  key={f.key}
                  {...f}
                  values={q.getAll(f.key)}
                  onChange={(values) => change({ [f.key]: values })}
                />
              ))}
          </PopoverContent>
        </Popover>
      </div>
      {selected.length > 0 && (
        <div className="iw-filterchips">
          {selected.map((f) => (
            <button
              key={f.key + ":" + f.value}
              type="button"
              aria-label={"Remove filter " + f.label}
              onClick={() => change({ [f.key]: q.getAll(f.key).filter((v) => v !== f.value) })}
            >
              {f.label}
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="iw-rosterorder">
        {!company && (
          <select
            className="iw-select"
            aria-label="People from run"
            value={scope}
            onChange={(e) => change({ scope: e.target.value === "all" ? null : e.target.value })}
          >
            <option value="all">All historical results</option>
            <option value="latest">Latest completed run per company</option>
            {eligible.map((r) => (
              <option key={r.id} value={r.id}>
                {r.companyName} · {stamp(r.started)} · {r.id.slice(0, 6)}
              </option>
            ))}
          </select>
        )}
        <span role="status">
          {filtered.length} {filtered.length === 1 ? "person" : "people"}
        </span>
        <label>
          <ArrowDownUp size={13} aria-hidden="true" />
          <select aria-label="Sort people" value={sort} onChange={(e) => change({ sort: e.target.value })}>
            {Object.entries(sortLabels)
              .filter(([k]) => !company || k !== "companyName")
              .flatMap(([k, label]) =>
                [false, true].map((reverse) => (
                  <option key={k + reverse} value={(reverse ? "-" : "") + k}>
                    {label} · {k === "lastSeen" ? (reverse ? "newest" : "oldest") : reverse ? "Z–A" : "A–Z"}
                  </option>
                )),
              )}
          </select>
        </label>
      </div>
      {!company && scope !== "all" && rs.some((r) => r.saved === null) && (
        <p className="iw-muted">Some older runs recorded only a partial list of saved profiles.</p>
      )}
      {filtered.length ? (
        <ul className="iw-personlist">
          {filtered.slice(offset, offset + pageSize).map((p) => (
            <PersonRow key={p.id} p={p} company={company} open={open} />
          ))}
        </ul>
      ) : (
        <div className="iw-rosterempty">
          <Search size={21} aria-hidden="true" />
          <h3>
            {segment.key === "email" && scoped.length ? "No published work emails" : "No matching people"}
          </h3>
          <p>
            {segment.key === "email" && scoped.length
              ? "The saved profiles in this view have no published work email."
              : "Try a different name, role or filter."}
          </p>
          <Button size="sm" variant="outline" onClick={reset}>
            Show all people
          </Button>
        </div>
      )}
      {pages > 1 && (
        <footer className="iw-pager">
          <span>
            {offset + 1}–{Math.min(offset + pageSize, filtered.length)} of {filtered.length}
          </span>
          <div>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Previous page"
              disabled={page === 1}
              onClick={() => update({ page: page - 1 })}
            >
              <ChevronLeft />
            </Button>
            <span>
              {page} / {pages}
            </span>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Next page"
              disabled={page >= pages}
              onClick={() => update({ page: page + 1 })}
            >
              <ChevronRight />
            </Button>
          </div>
        </footer>
      )}
    </section>
  );
}
