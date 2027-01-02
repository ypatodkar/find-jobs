// Durable company identities and last successful observations. Job refreshes never
// rebuild this catalogue from today's VC listings or discard quiet companies.
const fs = require("node:fs/promises");
const path = require("node:path");
const { detectAts, isSupported } = require("./ats");
const { isBlockedCompany, sizeBucket } = require("./match");

const DAY = 86400000;
const DISCOVERY_INTERVAL = 7 * DAY;
const HEADCOUNT_INTERVAL = 30 * DAY;
const REPAIR_INTERVAL = 7 * DAY;
const STATE_FILE = path.join(__dirname, "../data/scraper-state.json");
const SEED_FILE = path.join(__dirname, "../config/companies.json");
// India portfolio websites and their careers systems, as first found (portfolio.js).
const PORTFOLIO_SEED_FILE = path.join(__dirname, "../config/india-portfolio.json");
const META_FIELDS = ["stage", "markets", "logo"];
const due = (at, interval, now) => !at || Date.parse(now) - Date.parse(at) >= interval;
const nameKey = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function domainOf(value) {
  if (!value) return null;
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return null; }
}
function onDomain(host, domain) {
  return Boolean(host && domain && (host === domain || host.endsWith("." + domain)));
}
function emptyState() { return { version: 1, companies: {}, boards: {}, updatedAt: null }; }
function validateState(state) {
  if (state?.version !== 1 || !state.companies || Array.isArray(state.companies) || !state.boards || Array.isArray(state.boards)) {
    throw new Error("Invalid scraper state; refusing to reset the company registry");
  }
  for (const [id, co] of Object.entries(state.companies)) {
    if (co.id !== id || !co.company || !Array.isArray(co.firms) || !co.meta || !Array.isArray(co.lastJobs)) {
      throw new Error(`Invalid registry company: ${id}`);
    }
  }
  return state;
}
async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (err) { if (err.code === "ENOENT") return fallback; throw err; }
}
async function atomicJson(file, value, space = 0) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(value, null, space));
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

// A local import and refresh must not overwrite each other's state. CI additionally
// serializes runs using the deploy concurrency group.
async function withStateLock(file, work) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  let handle;
  try { handle = await fs.open(lock, "wx"); }
  catch (err) {
    if (err.code === "EEXIST") throw new Error(`Another registry operation holds ${lock}; remove it only if that process has stopped`);
    throw err;
  }
  try { await handle.writeFile(String(process.pid)); return await work(); }
  finally { await handle.close(); await fs.rm(lock, { force: true }); }
}

function boardKey(job) {
  const ats = detectAts(job.url);
  return ats && isSupported(ats.ats) ? `${ats.ats}:${ats.slug}` : null;
}

function findCompany(state, job, firmId) {
  const key = boardKey(job), domain = domainOf(job.domain);
  const companies = Object.values(state.companies);
  if (key) {
    const exact = companies.find((co) => co.key === key);
    if (exact) return exact;
  }
  // Only merge an unresolved company by domain. Two real ATS boards on one domain
  // can be separate subsidiaries; changing a working board requires validation.
  if (domain) {
    const candidates = companies.filter((co) => domainOf(co.meta.domain) === domain && (!key || !co.key));
    if (candidates.length === 1) return candidates[0];
  }
  const generic = /^(stealth|stealthstartup|confidential|undisclosed)$/.test(nameKey(job.company));
  const named = companies.filter((co) => (!key || !co.key) && nameKey(co.company) === nameKey(job.company) &&
    (!generic || co.firms.includes(firmId)) && (!domain || !co.meta.domain || domainOf(co.meta.domain) === domain));
  return named.length === 1 ? named[0] : named.find((co) => co.firms.includes(firmId));
}

// Keep observations out of the metadata published with each job. A portfolio
// can list many jobs for the same company on every discovery run.
function recordDomainConflict(co, observation) {
  const { domain, firmId, sourceUrl } = observation;
  const conflicts = co.domainConflicts ||= [];
  if (!conflicts.some((c) => c.domain === domain && c.firmId === firmId && c.sourceUrl === sourceUrl)) {
    conflicts.push(observation);
  }
}

// A maintainer's word settles a disagreement, which a listing's never does. A careers
// page on the replaced site goes too, or automatic repair would still start from it.
function confirmDomain(co, website, now = new Date().toISOString()) {
  const domain = domainOf(website), known = domainOf(co.meta.domain);
  if (!domain) throw new Error(`Not a website: ${website}`);
  if (domain !== known) {
    if (onDomain(domainOf(co.careersUrl), known)) co.careersUrl = null;
    co.meta.domain = domain;
  }
  co.domainConfirmedAt = now;
  delete co.domainConflicts;
}

function observeCompany(state, job, { firmId = null, sourceUrl = null, now, seeded = false, target = null } = {}) {
  if (!job.company || isBlockedCompany({ company: job.company, domain: job.domain, slug: detectAts(job.url)?.slug })) return null;
  const ats = detectAts(job.url);
  let co = target || findCompany(state, job, firmId);
  if (!co) {
    const identity = boardKey(job) || (domainOf(job.domain) ? `domain:${domainOf(job.domain)}` : `name:${nameKey(job.company)}`);
    let id = identity, suffix = 1;
    while (state.companies[id]) id = `${identity}:${suffix++}`;
    co = state.companies[id] = {
      id, company: job.company, key: null, ats: null, slug: null, firms: [], sources: [],
      meta: { staffCount: null, size: null, stage: null, markets: [], domain: null, logo: null },
      careersUrl: null, firstSeenAt: now, lastSeenAt: now, lastJobs: [],
      lastSuccessAt: null, consecutiveFailures: 0, lastRepairAt: null,
    };
  }
  // A portfolio listing can identify the right board and still give the wrong website.
  const domain = domainOf(job.domain), known = domainOf(co.meta.domain);
  const conflict = domain && known && !onDomain(domain, known);
  if (conflict) {
    recordDomainConflict(co, { domain, firmId, sourceUrl, observedAt: now });
  } else {
    if (domain && !known) co.meta.domain = job.domain;
    // For a correction by ID, companies.js checks the board before assigning it.
    if (!target && ats && isSupported(ats.ats) && !co.key) {
      co.ats = ats.ats; co.slug = ats.slug; co.key = `${ats.ats}:${ats.slug}`;
    }
    // Portfolio job pages can recommend other employers during resolution.
    if (!co.careersUrl && job.url && (!firmId || ats || !sourceUrl || domainOf(job.url) !== domainOf(sourceUrl))) {
      co.careersUrl = job.url;
    }
  }
  if (firmId && !co.firms.includes(firmId)) co.firms.push(firmId);
  if (sourceUrl && !co.sources.includes(sourceUrl)) co.sources.push(sourceUrl);
  co.lastSeenAt = now;
  for (const field of META_FIELDS) {
    if (conflict && field === "logo") continue; // it comes from the same doubtful website
    if (job[field] != null && (!Array.isArray(job[field]) || job[field].length)) co.meta[field] = job[field];
  }
  // Seeing the old value in our own snapshot is not fresh verification. We retain
  // its original timestamp. Missing values never erase existing evidence.
  if (Number.isFinite(job.staffCount) && job.staffCount > 0 && due(co.headcount?.observedAt, HEADCOUNT_INTERVAL, now)) {
    co.meta.staffCount = job.staffCount;
    co.meta.size = sizeBucket(job.staffCount);
    co.headcount = { value: job.staffCount, observedAt: now, sourceUrl, seeded };
  }
  return co;
}

function ingestBoard(state, firmId, result, now, sourceUrl, seeded = false) {
  if (result.status !== "ok") return;
  for (const job of result.jobs || []) observeCompany(state, job, { firmId, sourceUrl, now, seeded });
}

function compactBoardJobs(state) {
  const byKey = new Map(Object.values(state.companies).filter((co) => co.key && co.lastAtsSuccessAt).map((co) => [co.key, co]));
  for (const board of Object.values(state.boards)) {
    if (!board.jobs) continue;
    board.jobs = board.jobs.map((job) => {
      if (!byKey.has(boardKey(job))) return job;
      // The authoritative full posting is already saved once on the company. VC
      // copies only need identity and compensation for future merges.
      const { company, title, city, country, url, job_id, domain, employerHomepage, salaryMin, salaryMax, salary } = job;
      return { company, title, city, country, url, job_id, domain, employerHomepage, salaryMin, salaryMax, salary };
    });
  }
}

function seedResults(state, results, descriptions = {}, boards = {}) {
  if (!results?.scrapedAt) return;
  const now = results.scrapedAt;
  for (const [firmId, result] of Object.entries(results.firms || {})) {
    if (result.status !== "ok") continue;
    const restored = { ...result, jobs: (result.jobs || []).map((j) => ({ ...j, description: descriptions[j.job_id] || j.description || "" })) };
    const source = boards[firmId]?.host ? `https://${boards[firmId].host}` : null;
    ingestBoard(state, firmId, restored, now, source, true);
    state.boards[firmId] = { ...restored, lastSuccessAt: now, lastDiscoveryAt: now, lastAttemptAt: now };
    for (const job of restored.jobs) {
      const co = findCompany(state, job, firmId);
      if (!co) continue;
      const same = co.lastJobs.findIndex((j) => j.title === job.title && j.city === job.city);
      if (same < 0) co.lastJobs.push(job);
      else if (co.lastJobs[same].source !== "ats" && job.source === "ats") co.lastJobs[same] = job;
      co.lastSuccessAt = now;
      if (job.source === "ats") co.lastAtsSuccessAt = now;
    }
  }
  compactBoardJobs(state);
}

async function loadState(file = STATE_FILE, { seedFile = SEED_FILE, portfolioSeedFile = PORTFOLIO_SEED_FILE, resultsFile, descriptionsFile, boards = {} } = {}) {
  const saved = await readJson(file);
  const state = saved ? validateState(saved) : emptyState();
  const seed = await readJson(seedFile, { companies: [] });
  for (const co of seed.companies || []) {
    const owner = co.key && Object.values(state.companies).find((c) => c.key === co.key);
    const existing = state.companies[co.id] || owner || findCompany(state, { company: co.company, ...co.meta, url: co.careersUrl }, co.firms?.[0]);
    if (existing) {
      if (!existing.key && co.key && !owner) {
        existing.key = co.key;
        existing.ats = co.ats;
        existing.slug = co.slug;
        existing.careersUrl = co.careersUrl || existing.careersUrl;
      }
      existing.firms = [...new Set([...existing.firms, ...co.firms])];
      existing.sources = [...new Set([...existing.sources, ...co.sources])];
      continue;
    }
    state.companies[co.id] = { ...co, lastJobs: [], lastSuccessAt: null, consecutiveFailures: 0, lastRepairAt: null };
  }
  if (!saved && resultsFile) seedResults(state, await readJson(resultsFile), descriptionsFile ? await readJson(descriptionsFile, {}) : {}, boards);
  // Websites the seed knows and the state does not yet, so a state saved before India
  // existed starts with what the first careers check found instead of redoing it.
  const portfolioSeed = portfolioSeedFile ? await readJson(portfolioSeedFile, { sites: {} }) : { sites: {} };
  state.portfolio ||= { firms: {}, sites: {} };
  for (const [website, site] of Object.entries(portfolioSeed.sites || {})) {
    if (!state.portfolio.sites[website]) state.portfolio.sites[website] = { ...site, firms: [...site.firms] };
  }
  return validateState(state);
}

function atsEntry(co) { return { ...co, firms: new Set(co.firms) }; }
function seedPayload(state) {
  return { version: 1, companies: Object.values(state.companies).sort((a, b) => a.id.localeCompare(b.id)).map((co) => {
    const { id, company, key, ats, slug, firms, sources, meta, careersUrl, firstSeenAt, lastSeenAt, headcount } = co;
    return { id, company, key, ats, slug, firms, sources, meta, careersUrl, firstSeenAt, lastSeenAt, headcount };
  }) };
}
module.exports = {
  DAY, DISCOVERY_INTERVAL, HEADCOUNT_INTERVAL, REPAIR_INTERVAL, STATE_FILE, SEED_FILE, PORTFOLIO_SEED_FILE,
  due, domainOf, onDomain, emptyState, validateState, readJson, atomicJson, withStateLock,
  boardKey, findCompany, observeCompany, recordDomainConflict, confirmDomain, ingestBoard, compactBoardJobs, seedResults, loadState, atsEntry, seedPayload,
};
