import { call, json } from "../lib/auth.js";
export const api = (path, method, body) =>
  call("/admin/intelligence" + path, method ? json(method, body) : undefined);
export const historyFor = (id) => api("/runs/" + id + "/history");
export const traceFor = (id, step) => api("/runs/" + id + "/calls/" + step);
export const monthUTC = () => new Date().toISOString().slice(0, 7);
export const sections = {
  overview: "Overview",
  companies: "Companies",
  people: "People",
  runs: "Run History",
  usage: "Usage",
  settings: "Settings",
};
export const date = (value) =>
  value
    ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : null;
export const stamp = (value) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        year: "numeric",
      })
    : null;
export const providers = { openai: "OpenAI", exa: "Exa", jev: "Jev" };
export const profiles = ["linkedin", "github", "portfolio", "email"];
export const profileLabels = {
  linkedin: "LinkedIn",
  github: "GitHub",
  portfolio: "Portfolio",
  email: "Professional email",
};
export const relevance = (v) =>
  ({ yes: "Relevant", no: "Outside criteria", unknown: "Uncertain" })[v] || "Unassessed";
export const status = (v) =>
  ({ complete: "Complete", stopped: "Stopped", ready: "Ready", working: "Running" })[v] || v;
export const safeLink = (value) => {
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};
export const website = (c) =>
  c?.domain ? safeLink(c.domain.includes("://") ? c.domain : "https://" + c.domain) : null;
const normal = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();
const host = (s) =>
  normal(s)
    .replace(/^https?:\/\/(www\.)?|^www\./, "")
    .split("/")[0];
export function indexWorkspace(raw, jobData) {
  const byId = new Map(),
    names = new Map(),
    domains = new Map();
  for (const row of raw.companies) {
    const c = { ...row, positions: [], runs: [], people: [], cost: 0, last: null };
    byId.set(c.id, c);
    for (const [map, key] of [
      [names, normal(c.name)],
      [domains, host(c.domain)],
    ])
      if (key) map.set(key, [...(map.get(key) || []), c]);
  }
  const seen = new Set();
  for (const j of jobData.jobs) {
    const named = names.get(normal(j.company)) || [],
      sameDomain = domains.get(host(j.domain)) || [];
    const c =
      sameDomain.find((c) => named.includes(c)) ||
      (sameDomain.length === 1 ? sameDomain[0] : null) ||
      (named.length === 1 && (!j.domain || !named[0].domain) ? named[0] : null);
    const key = JSON.stringify([c?.id, j.url || j.job_id]);
    if (!c || seen.has(key)) continue;
    seen.add(key);
    c.positions.push(j);
    c.size ||= j.size;
    c.staffCount ??= j.staffCount;
  }
  const runs = raw.runs.map((r) => ({ ...r, companyName: byId.get(r.companyId)?.name || r.companyId }));
  const people = raw.people.map((p) => ({ ...p, companyName: byId.get(p.companyId)?.name || p.companyId }));
  for (const r of runs) {
    const c = byId.get(r.companyId);
    if (c) {
      c.runs.push(r);
      c.cost += r.cost;
      if (
        !r.reviewCandidate &&
        r.status === "complete" &&
        r.mode !== "comparison" &&
        (!c.last || c.last < r.updated)
      )
        c.last = r.updated;
    }
  }
  for (const p of people) byId.get(p.companyId)?.people.push(p);
  for (const c of byId.values()) {
    c.enriched = !!c.last || c.people.length > 0;
    c.status = c.enriched ? "Enriched" : c.runs.length ? status(c.runs[0].status) : "Not enriched";
    c.jobs = c.positions.length || (jobData.complete ? 0 : null);
  }
  return { ...raw, people, runs, byId, companies: [...byId.values()] };
}
export function parseRoute() {
  const q = new URLSearchParams(location.search);
  return {
    q,
    section: Object.hasOwn(sections, q.get("view"))
      ? q.get("view")
      : q.has("company") || q.has("name")
        ? "companies"
        : "overview",
  };
}
export function changeURL(base, patch) {
  const q = new URLSearchParams(base);
  for (const [k, v] of Object.entries(patch)) {
    q.delete(k);
    for (const x of Array.isArray(v) ? v : [v]) if (x != null && x !== "") q.append(k, String(x));
  }
  return q;
}
export function within(value, days) {
  return !days || (value && Date.now() - new Date(value).getTime() <= Number(days) * 86400000);
}
export function duration(r) {
  if (!["complete", "stopped"].includes(r.status)) return null;
  const sec = Math.max(0, Math.round((new Date(r.updated) - new Date(r.started)) / 1000));
  return sec >= 60 ? Math.floor(sec / 60) + "m " + (sec % 60) + "s" : sec + "s";
}
