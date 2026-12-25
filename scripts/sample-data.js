// Made-up job data, so the site runs without a live scrape.
//
//   node scripts/dev-server.js --sample          # serve it (nothing is written)
//   node scripts/sample-data.js <dir>            # write results.json + descriptions.json
//                                                # into <dir>, e.g. for DATA_DIR=<dir>
//
// Every company, job and description here is invented, and every company website is
// under .example, a domain reserved for examples. The investor ids are real ones from
// scraper/boards.js and scraper/india.js, because the site names investors from its own
// directory (web/src/data.js) by id.
//
// The raw postings go through the scraper's own rules (scraper/match.js keep and
// placeRows, scraper/id.js, scraper/salary.js, scraper/sponsorship.js), so rows come
// out in the shape a real scrape writes to data/results.json and data/descriptions.json,
// and postings the real scrape would drop (a sales role, a city outside both lists) are
// dropped here too. Dates are counted back from `now`, so "posted 2 days ago" stays true
// whenever the data is made.

const fs = require("fs");
const path = require("path");
const { keep, placeRows, deriveSeniority, sizeBucket } = require("../scraper/match");
const { jobId } = require("../scraper/id");
const { salaryRange } = require("../scraper/salary");
const { classifySponsorship } = require("../scraper/sponsorship");
const { toDisplayHtml } = require("../shared/description");

const DAY = 86400000;

// hq: where the company is based, "US" | "IN" | "other". firms: [] means a company added
// by URL, which lands in directJobs. ats: null means the role came from an investor's
// board rather than the company's own careers system.
const COMPANIES = [
  { name: "Quillfeather AI", stage: "Series A", staff: 42, markets: ["Artificial Intelligence", "Developer Tools"], firms: ["sequoia-capital", "khosla"], ats: "ashby", hq: "US" },
  { name: "Brightloom Robotics", stage: "Series B", staff: 160, markets: ["Robotics", "Manufacturing"], firms: ["lux-capital"], ats: "greenhouse", hq: "US" },
  { name: "Tidewell Health", stage: "Seed", staff: 9, markets: ["Healthcare"], firms: ["general-catalyst"], ats: "lever", hq: "US" },
  { name: "Cobaltline Security", stage: "Series C", staff: 480, markets: ["Cybersecurity"], firms: ["insight-partners", "redpoint"], ats: "greenhouse", hq: "US" },
  { name: "Mapleworks Data", stage: "Series A", staff: 65, markets: ["Data Infrastructure"], firms: ["redpoint"], ats: "ashby", hq: "US" },
  { name: "Orbitbay", stage: "Series D", staff: 1400, markets: ["Fintech", "Payments"], firms: ["thrive", "sequoia-capital"], ats: "greenhouse", hq: "US" },
  { name: "Pebblestack", stage: "Seed", staff: 6, markets: ["Developer Tools"], firms: ["homebrew"], ats: null, hq: "US" },
  { name: "Lanternfish Bio", stage: "Series A", staff: 38, markets: ["Biotech", "Artificial Intelligence"], firms: ["dcvc"], ats: "ashby", hq: "US" },
  { name: "Northgate Logistics", stage: "Series B", staff: 210, markets: ["Logistics"], firms: ["8vc"], ats: "lever", hq: "US" },
  { name: "Café Systems", stage: "Seed", staff: 14, markets: ["Restaurants", "Fintech"], firms: ["craft"], ats: null, hq: "US" },
  { name: "Harborlight Energy", stage: "Series A", staff: 55, markets: ["Climate", "Energy"], firms: ["khosla", "lux-capital"], ats: "greenhouse", hq: "US" },
  { name: "Glassriver", stage: "Series B", staff: 130, markets: ["Enterprise Software"], firms: [], ats: "ashby", hq: "US" },
  { name: "Sundial Labs", stage: "Series C", staff: 700, markets: ["Artificial Intelligence"], firms: ["general-catalyst", "titan"], ats: "greenhouse", hq: "US" },
  { name: "Kestrel Mobility", stage: "Series A", staff: 70, markets: ["Automotive", "Robotics"], firms: ["8vc"], ats: "lever", hq: "other" },
  { name: "Saffronpay", stage: "Series B", staff: 320, markets: ["Fintech"], firms: ["peak-xv", "nexus"], ats: "keka", hq: "IN" },
  { name: "Banyan Cloud", stage: "Series A", staff: 85, markets: ["Cloud Infrastructure"], firms: ["elevation", "3one4"], ats: "workable", hq: "IN" },
  { name: "Monsoon Analytics", stage: "Seed", staff: 18, markets: ["Data Infrastructure"], firms: ["titan"], ats: "keka", hq: "IN" },
  { name: "Lotusgrid", stage: "Series C", staff: 900, markets: ["E-commerce", "Logistics"], firms: ["peak-xv"], ats: "greenhouse", hq: "IN" },
  { name: "Chaiwala Tech", stage: "Seed", staff: 11, markets: ["Consumer"], firms: ["better"], ats: "workable", hq: "IN" },
  { name: "Neelkanth Robotics", stage: "Series A", staff: 47, markets: ["Robotics"], firms: ["kalaari"], ats: "keka", hq: "IN" },
];

// Titles cover every role and seniority the filters offer; the last two are the kind
// the real scrape drops (not a computing role).
const TITLES = [
  "Software Engineer", "Senior Software Engineer", "Staff Software Engineer", "Software Engineer, New Grad",
  "Junior Frontend Engineer", "Senior Backend Engineer", "Full Stack Engineer", "Machine Learning Engineer",
  "Senior Machine Learning Engineer", "Data Engineer", "Data Scientist", "Site Reliability Engineer",
  "Platform Engineer", "Security Engineer", "iOS Engineer", "Android Engineer", "Robotics Software Engineer",
  "Forward Deployed Engineer", "QA Automation Engineer", "Engineering Manager, Platform",
  "Director of Engineering", "Principal Engineer, Infrastructure",
  "Account Executive", "Office Manager",
];

const US_PLACES = [
  ["San Francisco, CA"], ["New York, NY"], ["Seattle, WA"], ["Austin, TX"], ["Boston, MA"], ["Palo Alto, CA"],
  ["Los Angeles, CA"], ["Chicago, IL"], ["Denver, CO"], ["Remote, US"], ["Remote"], ["Washington, DC"],
  ["Miami, FL"], ["San Francisco, CA", "New York, NY"],
  ["Toronto, Canada"], // in neither list: dropped
];
const IN_PLACES = [
  ["Bengaluru, Karnataka, India"], ["Bangalore, India"], ["Gurugram, Haryana, India"], ["Hyderabad, India"],
  ["Mumbai, India"], ["Pune, India"], ["Chennai, India"], ["Remote - India"], ["Kochi, India"],
];
const BOTH_PLACES = [["San Francisco, CA", "Bengaluru, Karnataka, India"], ["New York, NY", "Pune, India"]];

const VISA = [
  "We sponsor H-1B visas and support transfers for this role.",
  "We are unable to sponsor or take over sponsorship of an employment visa at this time.",
  "",
  "",
];

// Small seeded generator, so the same `now` always gives the same data.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const slugOf = (s) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "");

function describe(co, title, years, visa) {
  return toDisplayHtml(`
<p><strong>${co.name}</strong> is a ${co.stage === "Seed" ? "seed-stage" : co.stage} company working on ${co.markets.join(" and ").toLowerCase()}. This is sample text: the company and the role are made up.</p>
<h3>What you'll do</h3>
<ul>
<li>Design, build and ship features as a ${title.toLowerCase()}.</li>
<li>Write tests and review code with the rest of the team.</li>
<li>Talk to customers and turn what you learn into improvements.</li>
</ul>
<h3>What we're looking for</h3>
<ul>
<li>${years ? `${years}+ years of experience building production software.` : "A degree in computer science or equivalent practical experience. New graduates welcome."}</li>
<li>Experience with TypeScript, Python or Go.</li>
<li>Clear written communication.</li>
</ul>
<h3>Benefits</h3>
<ul><li>Health, dental and vision coverage.</li><li>Flexible time off.</li></ul>
${visa ? `<p>${visa}</p>` : ""}`);
}

function pay(r, country, seniority) {
  if (country === "IN") {
    if (r() < 0.5) return {};
    const lakh = { junior: 12, mid: 24, senior: 40, staff: 60, manager: 55, exec: 80 }[seniority] || 24;
    return salaryRange(lakh * 100000, lakh * 150000, "INR", "year");
  }
  const roll = r();
  if (roll < 0.2) return {}; // no pay published
  if (roll < 0.27) return salaryRange(45, 60, "USD", "hour"); // shown, but not filterable
  const base = { junior: 110, mid: 150, senior: 185, staff: 230, manager: 210, exec: 260 }[seniority] || 150;
  return salaryRange(base * 1000, (base + 40) * 1000, "USD", "year");
}

function career(seniority, r) {
  if (seniority === "junior") return "early";
  if (seniority === "mid") return ["early", "experienced", "unclear"][Math.floor(r() * 3)];
  return "experienced";
}

/** { results, descriptions }: the two files a scrape writes into data/. */
function sampleData(now = Date.now()) {
  const r = rng(20261225);
  const results = { scrapedAt: new Date(now).toISOString(), firms: {}, directJobs: [], sample: true };
  const descriptions = {};
  const firmIds = [...new Set(COMPANIES.flatMap((c) => c.firms))];
  for (const id of firmIds) {
    results.firms[id] = { firmId: id, host: null, status: "ok", reason: null, jobs: [], totalOnBoard: null, atsCompanies: 0, fromAts: 0, fromBoard: 0 };
  }
  // A board that failed this run, which the investors page explains.
  results.firms.wing = { firmId: "wing", host: "careers.wing.vc", status: "error", reason: "HTTP 503 from the board (sample)", jobs: [], totalOnBoard: null, atsCompanies: 0, fromAts: 0, fromBoard: 0 };

  COMPANIES.forEach((co, ci) => {
    const domain = `${slugOf(co.name)}.example`;
    const india = co.hq === "IN";
    const count = 9 + Math.floor(r() * 8);
    const rows = [];
    for (let i = 0; i < count; i++) {
      const title = TITLES[Math.floor(r() * TITLES.length)];
      const roll = r();
      const pool = india ? (roll < 0.85 ? IN_PLACES : US_PLACES) : roll < 0.12 ? BOTH_PLACES : roll < 0.25 ? IN_PLACES : US_PLACES;
      const locations = pool[Math.floor(r() * pool.length)];
      const hit = keep(title, locations, ["US", "IN"]);
      if (!hit) continue;
      const seniority = deriveSeniority(title);
      const years = { junior: 0, mid: 2, senior: 5, staff: 8, manager: 6, exec: 10 }[seniority];
      const visa = hit.country === "US" ? VISA[Math.floor(r() * VISA.length)] : "";
      const description = describe(co, title, years, visa);
      const sponsorship = classifySponsorship(description);
      const atsId = co.ats ? `${ci + 1}${String(i).padStart(3, "0")}` : null;
      const daysAgo = Math.floor(r() * r() * 60); // mostly recent, a few old
      const stale = r() < 0.05;
      const base = {
        job_id: jobId({ company: co.name, ats: co.ats, atsId, title, city: hit.city }),
        title,
        company: co.name,
        city: hit.city,
        locations,
        roles: hit.roles,
        url: `https://${domain}/careers/${atsId || i}`,
        posted: new Date(now - daysAgo * DAY - Math.floor(r() * DAY)).toISOString(),
        remote: /remote/i.test(locations.join(" ")),
        salaryMin: null, salaryMax: null, salary: null,
        ...pay(r, hit.country, seniority),
        seniority,
        career: career(seniority, r),
        sponsorship: sponsorship.status,
        sponsorshipEvidence: sponsorship.evidence,
        sponsorshipTypes: sponsorship.types,
        staffCount: co.staff,
        size: sizeBucket(co.staff),
        stage: co.stage,
        markets: co.markets,
        domain,
        logo: null,
        source: co.ats ? "ats" : "board",
        ...(co.ats ? { ats: co.ats } : {}),
        employerHomepage: `https://${domain}`,
        hq: co.hq,
        lastVerifiedAt: new Date(stale ? now - 9 * DAY : now).toISOString(),
        stale,
      };
      for (const row of placeRows(base, hit, (city) => jobId({ company: co.name, ats: co.ats, atsId, title, city }))) {
        rows.push(row);
        // About one in eight roles has no description, as some boards publish none.
        if (r() > 0.12) descriptions[row.job_id] = description;
      }
    }
    if (!co.firms.length) results.directJobs.push(...rows);
    for (const id of co.firms) {
      const firm = results.firms[id];
      firm.jobs.push(...rows);
      if (co.ats) { firm.atsCompanies++; firm.fromAts += rows.length; } else firm.fromBoard += rows.length;
    }
  });
  return { results, descriptions };
}

module.exports = { sampleData, COMPANIES };

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node scripts/sample-data.js <dir>   (writes results.json and descriptions.json)");
    process.exit(1);
  }
  const out = path.resolve(dir);
  const { results, descriptions } = sampleData();
  fs.mkdirSync(out, { recursive: true });
  for (const f of ["results.json", "descriptions.json"]) {
    if (fs.existsSync(path.join(out, f)) && !process.argv.includes("--force")) {
      console.error(`${path.join(out, f)} already exists. Pass --force to replace it.`);
      process.exit(1);
    }
  }
  fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(results));
  fs.writeFileSync(path.join(out, "descriptions.json"), JSON.stringify(descriptions));
  const jobs = new Set([...Object.values(results.firms).flatMap((f) => f.jobs), ...results.directJobs].map((j) => j.job_id));
  console.log(`Sample data in ${out}: ${jobs.size} roles at ${COMPANIES.length} companies, ${Object.keys(descriptions).length} descriptions.`);
}
