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
const defaults = { searches: 3, people: 20, exa: 10, openai: 5, jev: 5, run: 0.1 };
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
const includes = (hay, needle) =>
  typeof needle === "string" && needle.trim() && normalize(hay).includes(normalize(needle));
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
function acceptPeople(items, sources, company, knownPeople = []) {
  const people = [];
  for (const c of Array.isArray(items) ? items : []) {
    if (
      !c ||
      typeof c.name !== "string" ||
      !c.name.trim() ||
      c.name.length > 160 ||
      typeof c.title !== "string" ||
      !c.title.trim() ||
      c.title.length > 200 ||
      normalize(c.employer) !== normalize(company.name)
    )
      continue;
    const evidence = [];
    for (const claim of Array.isArray(c.evidence) ? c.evidence : []) {
      const s = sources[claim?.source];
      if (
        !s ||
        typeof claim.quote !== "string" ||
        !claim.quote.trim() ||
        claim.quote.length > 1800 ||
        !includes(s.text, claim.quote) ||
        !includes(claim.quote, c.name)
      )
        continue;
      evidence.push({
        url: s.url,
        quote: claim.quote,
        retrievedAt: s.retrievedAt,
        publicExcerpt: includes(s.text.slice(0, s.publicTextLength ?? s.text.length), claim.quote),
      });
    }
    const employment = evidence.filter((e) => includes(e.quote, c.title) && includes(e.quote, company.name));
    if (!employment.length) continue;
    const verified = new Set(employment.map((e) => new URL(e.url).hostname.replace(/^www\./, ""))).size > 1;
    const person = {
      name: c.name.trim(),
      title: c.title.trim(),
      company: company.name,
      evidence,
      verifiedAt: verified ? new Date().toISOString() : null,
    };
    if (knownPeople.some((p) => p.id === c.sameAs && normalize(p.name) === normalize(person.name)))
      person.sameAs = c.sameAs;
    for (const k of fieldNames) {
      const v = c[k];
      if (["experience", "interests", "articles", "projects"].includes(k)) {
        const list = Array.isArray(v)
          ? v
              .filter(
                (x) => typeof x === "string" && x.length <= 600 && evidence.some((e) => includes(e.quote, x)),
              )
              .slice(0, 12)
          : [];
        person[k] = list.length ? list : null;
      } else if (["linkedin", "github", "portfolio"].includes(k)) {
        const url = safeUrl(v);
        const cited =
          url &&
          evidence.some(
            (e) =>
              safeUrl(e.url) === url ||
              (e.quote.match(/https?:\/\/[^\s"<>]+/gi) || []).some(
                (link) => safeUrl(link.replace(/[),.;]+$/, "")) === url,
              ),
          );
        const u = cited ? new URL(url) : null;
        const host = u?.hostname.replace(/^www\./, "");
        const ok =
          k === "linkedin"
            ? host === "linkedin.com" && /^\/in\/[^/]+\/?$/.test(u.pathname)
            : k === "github"
              ? host === "github.com" && /^\/[\w-]+\/?$/.test(u.pathname)
              : !!u;
        person[k] = ok && cited ? url : null;
      } else if (k === "email") {
        const address = typeof v === "string" ? v.toLowerCase() : "";
        const workDomain = company.domain && address.endsWith("@" + company.domain.toLowerCase());
        person.email =
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) &&
          evidence.some(
            (e) =>
              e.publicExcerpt &&
              (e.quote.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []).includes(
                address,
              ) &&
              (workDomain || /\b(work|professional|business)\s+(email|contact)\b/i.test(e.quote)),
          )
            ? address
            : null;
      } else
        person[k] =
          typeof v === "string" && v.length <= 200 && evidence.some((e) => includes(e.quote, v)) ? v : null;
    }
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
  if (p.email) keys.push("email:" + p.email);
  for (const e of p.evidence) {
    const u = new URL(e.url);
    u.search = "";
    u.hash = "";
    keys.push("source:" + digest(normalize(p.name) + "|" + u.href.replace(/\/$/, "")));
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
};
