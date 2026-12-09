const { createHash } = require("node:crypto");
const roles = [
  "Founders / Co-founders",
  "CEO",
  "CTO",
  "VP of Engineering",
  "Head of Engineering",
  "Engineering Directors",
  "Engineering Managers",
  "Staff / Principal Engineers",
  "Entire Engineering Team",
  "Recruiters",
];
const angles = [
  "professional profiles",
  "company team and leadership",
  "engineering articles and projects",
  "recruiting team",
];
const defaults = { searches: 3, people: 20, exa: 10, openai: 5, jev: 5, run: 10 };
const error = (status, message) => Object.assign(new Error(message), { status });
const digest = (value) => createHash("sha256").update(value).digest("hex");
function adminAccount(account, env) {
  const allowed = env.ADMIN_GOOGLE_EMAIL?.trim().toLowerCase();
  return account && allowed && account.email?.toLowerCase() === allowed
    ? { ...account, isAdmin: true }
    : account;
}
function number(value, min, max, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value)))
    throw error(400, "A limit is outside the allowed range.");
  return value;
}
function short(value, max) {
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f]/.test(value))
    throw error(400, "Invalid discovery text.");
  return value.trim();
}
function budgetSettings(raw) {
  return Object.fromEntries(["exa", "openai", "jev", "run"].map((k) => [k, number(raw[k], 0, 10000)]));
}
function criteria(input) {
  if (!Array.isArray(input.roles) || input.roles.some((r) => !roles.includes(r)))
    throw error(400, "Choose supported roles.");
  const custom = input.custom || [];
  if (!Array.isArray(custom) || custom.length > 8) throw error(400, "Use up to eight custom titles.");
  const selected = [...new Set([...input.roles, ...custom.map((r) => short(r, 80))].filter(Boolean))];
  if (!selected.length) throw error(400, "Select a role or enter a custom title.");
  return {
    roles: selected,
    location: short(input.location ?? "", 160),
    searches: number(input.searches ?? defaults.searches, 1, 12, true),
    people: number(input.people ?? defaults.people, 1, 100, true),
    fresh: input.fresh === true,
  };
}
function makeQuery(company, config, focus) {
  if (
    !Array.isArray(focus?.roles) ||
    !focus.roles.length ||
    focus.roles.some((r) => !config.roles.includes(r)) ||
    !angles.includes(focus.angle)
  )
    throw error(422, "The model requested a search outside the selected criteria.");
  const slots = {
    company: company.name,
    domain: company.domain,
    roles: focus.roles.join(" or "),
    location: config.location,
  };
  // The model writes the query; only trusted search facets can introduce names.
  const template = typeof focus.phrasing === "string" ? focus.phrasing : "";
  const vocabulary = new Set(
    "find identify show employees people professionals current working at for in based on with whose as who are the and or from team leadership members across of within serving engineering leading hiring professional profiles".split(
      " ",
    ),
  );
  const words = template
    .replace(/\{(company|roles|domain|location)\}/g, " ")
    .toLowerCase()
    .split(/[\s,?.-]+/)
    .filter(Boolean);
  const valid =
    template.length <= 300 &&
    template.includes("{company}") &&
    template.includes("{roles}") &&
    words.every((w) => vocabulary.has(w));
  const lead = valid
    ? template.replace(/\{(company|roles|domain|location)\}/g, (_, k) => slots[k] || "").trim()
    : null;
  return [
    lead || company.name,
    (!lead || !template.includes("{domain}")) && company.domain,
    !lead && slots.roles,
    (!lead || !template.includes("{location}")) && config.location,
    focus.angle,
    "current team members; names, titles, professional history, public work email, LinkedIn, GitHub, portfolios, technical interests, articles and projects",
  ]
    .filter(Boolean)
    .join(" · ");
}
function safeUrl(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  try {
    const u = new URL(input);
    return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
const normalize = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
const fieldNames = [
  "location",
  "linkedin",
  "github",
  "portfolio",
  "email",
  "experience",
  "interests",
  "articles",
  "projects",
];
const listFields = new Set(["experience", "interests", "articles", "projects"]);
function publicEmails(source) {
  const text = source.text.slice(0, source.publicTextLength ?? source.text.length);
  return [...new Set(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [])];
}
function formatField(key, values, source) {
  if (!Array.isArray(values) || !values.length || !values.every((v) => typeof v === "string" && v.trim()))
    return null;
  if (listFields.has(key)) return values;
  const [value] = values;
  if (key === "email")
    return publicEmails(source).find((email) => email.toLowerCase() === value.toLowerCase()) || null;
  if (["linkedin", "github", "portfolio"].includes(key)) {
    const url = safeUrl(value);
    if (!url) return null;
    const u = new URL(url),
      host = u.hostname.replace(/^www\./, "");
    if (key === "linkedin" && (host !== "linkedin.com" || !/^\/in\/[^/]+\/?$/.test(u.pathname))) return null;
    if (key === "github" && (host !== "github.com" || !/^\/[\w-]+\/?$/.test(u.pathname))) return null;
    return url;
  }
  return value;
}
// Sol owns semantic verification. Here we validate types and resolve citations
// against the exact source array in the recorded extraction request.
function acceptPeople(items, sources, company, knownPeople = [], decisions = []) {
  if (!Array.isArray(items)) throw error(502, "Missing extracted candidate array.");
  const people = [];
  for (const [index, c] of items.entries()) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (!name) {
      decisions.push({ index, action: "invalid", reason: "Candidate has no usable name." });
      continue;
    }
    const evidence = [];
    const issues = [];
    for (const e of Array.isArray(c.evidence) ? c.evidence : []) {
      const src = Number.isInteger(e?.source) && sources[e.source];
      if (!src || !safeUrl(src.url) || typeof e.quote !== "string" || !e.quote.trim()) {
        issues.push("Invalid evidence reference or excerpt.");
        continue;
      }
      evidence.push({ url: src.url, quote: e.quote, retrievedAt: src.retrievedAt });
    }
    const reason = typeof c.reason === "string" && c.reason.trim() ? c.reason : null;
    const supported = evidence.length > 0 && !!reason;
    if (c.employment === "incorrect" && supported) {
      decisions.push({ index, name, action: "rejected", stage: "employment", reason, evidence });
      continue;
    }
    const employment = c.employment === "verified" && supported ? "verified" : "uncertain";
    const person = {
      name,
      title: evidence.length && typeof c.title === "string" ? c.title.trim() || null : null,
      company: company.name,
      employment,
      employmentReason: reason || "Current employment is unconfirmed.",
      evidence,
      verifiedAt: employment === "verified" ? new Date().toISOString() : null,
      fieldSources: {},
    };
    if (c.sameAs && knownPeople.some((p) => p.id === c.sameAs)) person.sameAs = c.sameAs;
    for (const key of fieldNames) person[key] = null;
    for (const a of Array.isArray(c.attributes) ? c.attributes : []) {
      if (!fieldNames.includes(a?.field)) continue;
      const src = Number.isInteger(a.source) && sources[a.source];
      const value = src && safeUrl(src.url) ? formatField(a.field, a.values, src) : null;
      if (!value) {
        issues.push(a.field + ": invalid value or source reference.");
        continue;
      }
      person[a.field] = listFields.has(a.field)
        ? [...new Set([...(person[a.field] || []), ...value])]
        : value;
      (person.fieldSources[a.field] ||= []).push(src.url);
    }
    decisions.push({ index, name, action: "retained", employment, reason: person.employmentReason, issues });
    people.push(person);
  }
  return people;
}
function identities(p) {
  const keys = [];
  for (const k of ["linkedin", "github"])
    if (p[k]) {
      const u = new URL(p[k]);
      keys.push(k + ":" + u.pathname.toLowerCase().replace(/\/$/, ""));
    }
  return [...new Set(keys)];
}
module.exports = {
  roles,
  angles,
  defaults,
  error,
  digest,
  adminAccount,
  criteria,
  budgetSettings,
  makeQuery,
  safeUrl,
  normalize,
  acceptPeople,
  identities,
  fieldNames,
  publicEmails,
};
