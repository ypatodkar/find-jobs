// Direct-from-company job fetching.
//
// A portfolio company's own applicant tracking system is the source of truth for
// its openings — VC aggregator boards lag it and drop roles. We never have to
// discover a company's careers page: the apply URLs already scraped from the VC
// boards tell us which ATS it uses and under what slug.
//
// Covers Ashby, Greenhouse and Lever (~83% of US portfolio companies), and Keka,
// Workable, SmartRecruiters, Recruitee and BambooHR, which most Indian startups that
// publish their openings use. Anything else keeps its VC-board listing rather than
// being dropped.

const { keep, placeRows, countryMix, deriveSeniority, isBlockedCompany } = require("./match");
const { salaryRange } = require("./salary");
const { jobId } = require("./id");
const { classifySponsorship, toPlainText } = require("./sponsorship");
const { toDisplayHtml } = require("../shared/description");

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";

const CONCURRENCY = 6;
const TIMEOUT_MS = 25000; // large boards (Anduril, Databricks) are slow to serialise
const RETRIES = 1;
// What fetch rejects with when the controller or AbortSignal.timeout gives up on it.
const TIMED_OUT = new Set(["AbortError", "TimeoutError"]);

/**
 * Work out which ATS an apply URL belongs to, the company's slug on it, and where
 * possible the individual posting id. The posting id is what `id.js` hangs a stable
 * job id off, and reading it from the URL means a role keeps the same id whether it
 * reached us through phase 2 enrichment or stayed a VC-board listing.
 */
function detectAts(rawUrl) {
  if (!rawUrl) return null;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, "");
  // Decode here so the adapters can re-encode cleanly; a slug like "Resolve%20AI"
  // would otherwise be double-encoded into "Resolve%2520AI".
  const seg = u.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  if (host === "jobs.ashbyhq.com") {
    // jobs.ashbyhq.com/{slug}/{posting uuid}
    return seg[0] ? { ats: "ashby", slug: seg[0], postingId: seg[1] || null } : null;
  }
  if (["boards.greenhouse.io", "job-boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"].includes(host)) {
    // Embedded boards carry the slug in ?for= and the posting in ?gh_jid=,
    // hosted boards use /{slug}/jobs/{id}.
    const embedded = u.searchParams.get("for");
    if (embedded) {
      return { ats: "greenhouse", slug: embedded, postingId: u.searchParams.get("gh_jid") || null };
    }
    if (seg[0] === "embed") return null;
    const hosted = seg[1] === "jobs" ? seg[2] : null;
    return seg[0] ? { ats: "greenhouse", slug: seg[0], postingId: hosted || null } : null;
  }
  if (host === "jobs.lever.co") {
    // jobs.lever.co/{slug}/{posting uuid}
    return seg[0] ? { ats: "lever", slug: seg[0], postingId: seg[1] || null } : null;
  }
  // The systems Indian startups mostly use. Keka and BambooHR give each company a
  // subdomain; Workable and SmartRecruiters a path. A shared subdomain (cdn.keka.com)
  // is not a company.
  const sub = host.split(".")[0];
  if (host.endsWith(".keka.com") && seg[0] === "careers" && !/^(cdn|www|app|help|blog|api)$/.test(sub)) {
    return { ats: "keka", slug: sub, postingId: seg[1] === "jobdetails" ? seg[2] || null : null };
  }
  if (host === "apply.workable.com" && seg[0] && !/^(api|j)$/.test(seg[0])) {
    // apply.workable.com/{slug}/j/{shortcode}
    return { ats: "workable", slug: seg[0].toLowerCase(), postingId: seg[1] === "j" ? seg[2] || null : null };
  }
  if (["jobs.smartrecruiters.com", "careers.smartrecruiters.com"].includes(host) && seg[0]) {
    // jobs.smartrecruiters.com/{slug}/{posting id}-{title}
    return { ats: "smartrecruiters", slug: seg[0], postingId: (seg[1] || "").split("-")[0] || null };
  }
  if (host.endsWith(".recruitee.com") && !/^(www|app|api|blog|support)$/.test(sub)) {
    return { ats: "recruitee", slug: sub, postingId: null };
  }
  if (host.endsWith(".bamboohr.com") && /^(careers|jobs)$/.test(seg[0] || "") && !/^(www|api)$/.test(sub)) {
    return { ats: "bamboohr", slug: sub, postingId: seg[0] === "careers" && /^\d+$/.test(seg[1] || "") ? seg[1] : null };
  }
  return null;
}

async function getOnce(url, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "user-agent": UA, accept: "application/json", ...(init.headers || {}) },
      signal: ctrl.signal,
    });
    if (res.status === 304 && init.headers?.["if-none-match"]) return { notModified: true };
    if (res.status === 404) {
      const e = new Error("board not found");
      e.permanent = true; // slug is wrong or the company left this ATS — retrying won't help
      throw e;
    }
    if (res.status === 429) throw new Error("rate limited");
    if (!res.ok) throw new Error("HTTP " + res.status);
    return { data: await res.json(), etag: res.headers?.get?.("etag") ?? null };
  } finally {
    clearTimeout(timer);
  }
}

// Retries transient failures (timeouts, 429s, 5xx) once; never retries a 404.
async function getFeed(url, init) {
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      return await getOnce(url, init);
    } catch (err) {
      lastErr = err;
      if (err.permanent) break;
      if (attempt < RETRIES) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  throw lastErr;
}

async function getJson(url, init) {
  return (await getFeed(url, init)).data;
}

// Only an endpoint that returns the entire board in one response can validate
// the whole saved listing with a single ETag.
function singleResponseBoard(urlFor, parse) {
  return async (slug, etag) => {
    const headers = etag ? { "if-none-match": etag } : {};
    const feed = await getFeed(urlFor(encodeURIComponent(slug)), { headers });
    if (feed.notModified) return feed;
    return { jobs: parse(feed.data), etag: feed.etag };
  };
}

// A careers page as text, for the one system (Keka) whose job feed is named in it.
async function getText(url) {
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) { await res.body?.cancel(); const e = new Error("board not found"); e.permanent = true; throw e; }
  if (!res.ok) { await res.body?.cancel(); throw new Error("HTTP " + res.status); }
  return res.text();
}

const place = (...parts) => parts.filter(Boolean).join(", ");
// SmartRecruiters and Workable give a country code; the location matchers want a name.
const COUNTRY_NAMES = { in: "India", us: "United States" };

function ashbySalary(compensation) {
  const salaries = (compensation?.summaryComponents || []).filter((c) => c.compensationType === "Salary" && c.minValue > 0);
  const s = salaries.find((c) => /year/i.test(c.interval || "")) || salaries[0];
  return salaryRange(s?.minValue, s?.maxValue > s?.minValue ? s.maxValue : null, s?.currencyCode, s?.interval);
}


// "Palo Alto, CA" from Ashby's structured address, or null. Region is included because
// several metro matchers disambiguate on it — "Portland, OR" is tracked and Portland,
// Maine is not, and "Cambridge, MA" has to be told apart from Cambridge, England.
function postalPlace(address) {
  const a = address && address.postalAddress;
  if (!a || !a.addressLocality) return null;
  return a.addressRegion ? `${a.addressLocality}, ${a.addressRegion}` : a.addressLocality;
}

const SINGLE_RESPONSE_BOARDS = {
  ashby: singleResponseBoard((slug) => `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`, (data) => {
    if (!Array.isArray(data?.jobs)) throw new Error("invalid Ashby jobs response");
    return data.jobs.filter((j) => j.isListed !== false).map((j) => ({
      id: j.id || null,
      title: j.title,
      // `location` is whatever the employer typed, which is often a label rather than
      // a place: "HQ", "Main Office", a team name. address.postalAddress is Ashby's
      // structured field and carries the real city, so it is appended as one more
      // candidate rather than replacing anything — matchCity already takes the first
      // tracked metro it finds across the whole list, so a good display string still
      // wins and a useless one no longer costs the posting.
      //
      // It is also sometimes the more accurate of the two: NorthwoodSpace labels its
      // roles "Torrance, CA" while the postal address says Los Angeles.
      locations: [
        j.location,
        ...(j.secondaryLocations || []).map((s) => (typeof s === "string" ? s : s && s.location)),
        postalPlace(j.address),
      ],
      url: j.jobUrl || j.applyUrl,
      posted: j.publishedAt || null,
      remote: j.isRemote === true || /remote/i.test(j.workplaceType || ""),
      ...ashbySalary(j.compensation),
      description: j.descriptionPlain || j.descriptionHtml || "",
      // The HTML for display: it keeps the paragraphs and lists the plain text loses.
      displayDescription: j.descriptionHtml || j.descriptionPlain || "",
    }));
  }),

  greenhouse: singleResponseBoard((slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`, (data) => {
    if (!Array.isArray(data?.jobs)) throw new Error("invalid Greenhouse jobs response");
    return data.jobs.map((j) => ({
      id: j.id != null ? String(j.id) : null,
      title: j.title,
      locations: [j.location && j.location.name, ...(j.offices || []).map((o) => o.name)],
      url: j.absolute_url,
      posted: j.first_published || j.updated_at || null,
      remote: /remote/i.test((j.location && j.location.name) || ""),
      salary: null,
      description: j.content || "",
    }));
  }),

  lever: singleResponseBoard((slug) => `https://api.lever.co/v0/postings/${slug}?mode=json`, (data) => {
    if (!Array.isArray(data)) throw new Error("invalid Lever jobs response");
    return data.map((j) => {
      const c = j.categories || {};
      return {
        id: j.id || null,
        title: j.text,
        // `location` is often just "United States"; allLocations holds the real cities.
        locations: c.allLocations && c.allLocations.length ? c.allLocations : [c.location],
        url: j.hostedUrl || j.applyUrl,
        posted: j.createdAt ? new Date(j.createdAt).toISOString() : null,
        remote: /remote/i.test(j.workplaceType || ""),
        ...salaryRange(j.salaryRange?.min, j.salaryRange?.max, j.salaryRange?.currency, j.salaryRange?.interval),
        description: [
          j.descriptionPlain,
          j.descriptionBodyPlain,
          ...(j.lists || []).map((list) => `${list.text || ""}. ${toPlainText(list.content || "")}`),
          j.additionalPlain,
        ].filter(Boolean).join(". "),
        displayDescription: [
          j.description,
          ...(j.lists || []).map((list) => `<h3>${list.text || ""}</h3><ul>${list.content || ""}</ul>`),
          j.additional,
        ].filter(Boolean).join(""),
      };
    });
  }),
};

const ADAPTERS = {};

// Keka publishes each company's openings through the widget its careers page embeds.
// The page names the company's portal id (in /ats/documents/{id}/), and the widget's
// feed under that id is the whole list, with structured locations and full HTML.
ADAPTERS.keka = async function keka(slug) {
  const page = await getText(`https://${slug}.keka.com/careers/`);
  const portal = (/\/ats\/documents\/([0-9a-f-]{36})\//i.exec(page) || [])[1];
  if (!portal) throw new Error("Keka careers page names no portal id");
  const data = await getJson(`https://${slug}.keka.com/careers/api/embedjobs/default/active/${portal}`);
  if (!Array.isArray(data)) throw new Error("invalid Keka jobs response");
  return data.map((j) => ({
    id: j.id != null ? String(j.id) : null,
    title: j.title,
    locations: (j.jobLocations || []).flatMap((l) => [place(l.city, l.state, l.countryName), l.name]),
    url: `https://${slug}.keka.com/careers/jobdetails/${j.id}`,
    posted: j.publishedOn || null,
    remote: (j.jobLocations || []).some((l) => /remote/i.test(l.name || "")),
    salary: null,
    description: j.description || "",
  }));
};

// Ten rows a page, with a token for the next; descriptions need a request per role,
// so only the list is read and the classifier works from the title.
ADAPTERS.workable = async function workable(slug) {
  const out = [];
  let token = null;
  for (let page = 0; page < 30; page++) {
    const data = await getJson(`https://apply.workable.com/api/v3/accounts/${encodeURIComponent(slug)}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "", location: [], department: [], worktype: [], remote: [], ...(token ? { token } : {}) }),
    });
    if (!Array.isArray(data?.results)) throw new Error("invalid Workable jobs response");
    for (const j of data.results) {
      out.push({
        id: j.shortcode || (j.id != null ? String(j.id) : null),
        title: j.title,
        locations: [j.location, ...(j.locations || [])].filter(Boolean).map((l) => place(l.city, l.region, l.country || COUNTRY_NAMES[String(l.countryCode || "").toLowerCase()])),
        url: `https://apply.workable.com/${slug}/j/${j.shortcode}/`,
        posted: j.published || null,
        remote: !!j.remote || j.workplace === "remote",
        salary: null,
        description: "",
      });
    }
    if (!data.nextPage) break;
    token = data.nextPage;
  }
  return out;
};

ADAPTERS.smartrecruiters = async function smartrecruiters(slug) {
  const out = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const data = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100&offset=${offset}`);
    if (!Array.isArray(data?.content)) throw new Error("invalid SmartRecruiters jobs response");
    for (const j of data.content) {
      const l = j.location || {};
      out.push({
        id: j.id || null,
        title: j.name,
        locations: [l.fullLocation, place(l.city, l.region, COUNTRY_NAMES[String(l.country || "").toLowerCase()] || l.country)],
        url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
        posted: j.releasedDate || null,
        remote: !!l.remote,
        salary: null,
        description: "",
      });
    }
    if (out.length >= (data.totalFound || 0) || !data.content.length) break;
  }
  return out;
};

ADAPTERS.recruitee = async function recruitee(slug) {
  const data = await getJson(`https://${slug}.recruitee.com/api/offers/`);
  if (!Array.isArray(data?.offers)) throw new Error("invalid Recruitee jobs response");
  return data.offers.map((j) => ({
    id: j.id != null ? String(j.id) : null,
    title: j.title,
    locations: [j.location, place(j.city, j.state_name, j.country)],
    url: j.careers_url || `https://${slug}.recruitee.com/o/${j.slug}`,
    posted: j.published_at || j.created_at || null,
    remote: !!j.remote,
    salary: null,
    description: [j.description, j.requirements].filter(Boolean).join(""),
  }));
};

ADAPTERS.bamboohr = async function bamboohr(slug) {
  const data = await getJson(`https://${slug}.bamboohr.com/careers/list`);
  if (!Array.isArray(data?.result)) throw new Error("invalid BambooHR jobs response");
  return data.result.map((j) => ({
    id: j.id != null ? String(j.id) : null,
    title: j.jobOpeningName,
    locations: [place(j.location?.city, j.location?.state, j.location?.country), place(j.atsLocation?.city, j.atsLocation?.state, j.atsLocation?.country)],
    url: `https://${slug}.bamboohr.com/careers/${j.id}`,
    posted: null,
    remote: !!j.isRemote,
    salary: null,
    description: "",
  }));
};

const SUPPORTED = [...Object.keys(SINGLE_RESPONSE_BOARDS), ...Object.keys(ADAPTERS)];
const isSupported = (ats) => SUPPORTED.includes(ats);

// Every company is read for both lists: a US company's Bengaluru roles belong in the
// India list as much as an Indian company's do.
const COUNTRIES = ["US", "IN"];

/** Fetch one company's live openings, filtered to target cities and engineering roles. */
async function fetchCompany(entry) {
  if (!isSupported(entry.ats)) return { ...entry, ok: false, reason: "unsupported ATS", jobs: [] };
  try {
    const single = SINGLE_RESPONSE_BOARDS[entry.ats];
    const feed = single ? await single(entry.slug, entry.etag) : { jobs: await ADAPTERS[entry.ats](entry.slug) };
    if (feed.notModified) return { ...entry, ok: true, notModified: true, jobs: null };
    const raw = feed.jobs;
    const jobs = [];
    for (const j of raw) {
      const locations = (j.locations || []).filter(Boolean);
      // A company only Indian investors list is read for India alone (registry-pipeline.js).
      const hit = keep(j.title, locations, entry.countries || COUNTRIES);
      if (!hit) continue;
      // Prefer the id the API gave us; fall back to the one in the apply URL so a
      // job keeps its identity even if an adapter stops returning `id`.
      const atsId = j.id || (detectAts(j.url) || {}).postingId || null;
      const sponsorship = classifySponsorship(j.description);
      jobs.push(...placeRows({
        job_id: jobId({ company: entry.company, ats: entry.ats, atsId, title: j.title, city: hit.city }),
        title: j.title,
        company: entry.company,
        city: hit.city,
        locations: locations.slice(0, 3),
        roles: hit.roles,
        url: j.url || "",
        posted: j.posted,
        remote: !!j.remote,
        salaryMin: j.salaryMin || null,
        salaryMax: j.salaryMax || null,
        salary: j.salary || null,
        seniority: deriveSeniority(j.title),
        sponsorship: sponsorship.status,
        sponsorshipEvidence: sponsorship.evidence,
        sponsorshipTypes: sponsorship.types,
        // Company-level facts don't exist on an ATS board — they're carried over from
        // whichever VC board introduced us to this company.
        staffCount: entry.meta.staffCount,
        size: entry.meta.size,
        stage: entry.meta.stage,
        markets: entry.meta.markets,
        domain: entry.meta.domain,
        logo: entry.meta.logo,
        source: "ats",
        ats: entry.ats,
        // Moved out into descriptions.json by scrape.js before results.json is written.
        description: toDisplayHtml(j.displayDescription ?? j.description),
      }, hit, (city) => jobId({ company: entry.company, ats: entry.ats, atsId, title: j.title, city })));
    }
    // Where every opening is, engineering or not: what tells where the company is
    // based (registry-pipeline.js).
    const mix = countryMix(raw.map((j) => (j.locations || []).filter(Boolean)));
    return { ...entry, ok: true, jobs, scanned: raw.length, mix, etag: feed.etag ?? null };
  } catch (err) {
    // A board that runs out of time is up, only slow to answer. It is not a failure of
    // the saved address, so it must not count towards the three that send a company to
    // careers repair.
    if (TIMED_OUT.has(err.name)) return { ...entry, ok: true, jobs: [], scanned: 0, etag: null };
    return { ...entry, ok: false, reason: err.message, jobs: [] };
  }
}

/** Run fetchCompany over many companies with a bounded number of open requests. */
async function fetchAll(entries, onProgress) {
  const out = new Map();
  let i = 0;
  let done = 0;

  async function worker() {
    while (i < entries.length) {
      const entry = entries[i++];
      const res = await fetchCompany(entry);
      out.set(entry.key, res);
      done++;
      if (onProgress) onProgress({ done, total: entries.length, company: entry.company, ok: res.ok, count: res.jobs?.length ?? null, notModified: !!res.notModified });
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));
  return out;
}

/**
 * Build the company registry from already-scraped VC board jobs.
 * Key is `ats:slug`, so the same company found via several VC portfolios collapses
 * into one entry that remembers every firm that backs it.
 */
function buildRegistry(firms) {
  const registry = new Map();
  for (const [firmId, r] of Object.entries(firms)) {
    if (r.status !== "ok") continue;
    for (const job of r.jobs || []) {
      const d = detectAts(job.url);
      if (!d || !isSupported(d.ats)) continue;
      // Blocked here rather than after fetching, so their board is never requested.
      if (isBlockedCompany({ company: job.company, domain: job.domain, slug: d.slug })) continue;
      const key = `${d.ats}:${d.slug}`;
      if (!registry.has(key)) {
        registry.set(key, {
          key, ats: d.ats, slug: d.slug, company: job.company, firms: new Set(),
          meta: { staffCount: null, size: null, stage: null, markets: [], domain: null, logo: null },
        });
      }
      const entry = registry.get(key);
      entry.firms.add(firmId);

      // Only the Consider boards publish company facts, so take the first non-empty
      // value seen across every board that lists this company.
      const m = entry.meta;
      if (m.staffCount == null && job.staffCount != null) { m.staffCount = job.staffCount; m.size = job.size; }
      if (!m.stage && job.stage) m.stage = job.stage;
      if (!m.domain && job.domain) m.domain = job.domain;
      if (!m.logo && job.logo) m.logo = job.logo;
      if (job.markets && job.markets.length) {
        for (const mk of job.markets) if (!m.markets.includes(mk)) m.markets.push(mk);
      }
    }
  }
  return registry;
}

module.exports = { detectAts, isSupported, buildRegistry, fetchAll, fetchCompany, SUPPORTED, CONCURRENCY };
