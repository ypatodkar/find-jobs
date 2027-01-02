// Follow actual careers links, rather than guessing ATS slugs from company names.
const { detectAts } = require("./ats");
const { readPublicPage } = require("./public-page");
const { domainOf } = require("./registry");

async function readPage(raw) {
  const { status, url, body } = await readPublicPage(raw, {
    headers: { "user-agent": "FindJobs-Careers/1.0", accept: "text/html" },
    timeout: 12000, maxBytes: 2 * 1024 * 1024, redirects: 4,
    // An ATS redirect already identifies the board; no need to download its UI.
    stopAt: detectAts,
  });
  if (!body && !detectAts(url) && (status < 200 || status > 299)) throw new Error(`Careers HTTP ${status}`);
  return { url, html: body };
}

function linksFrom(html, base) {
  const links = new Set();
  const decoded = html.replace(/&amp;/g, "&").replace(/\\\//g, "/");
  const patterns = [/(?:href|src|action)\s*=\s*["']([^"']+)["']/gi, /https:\/\/(?:jobs\.ashbyhq\.com|(?:boards|job-boards)\.greenhouse\.io|jobs\.lever\.co)\/[^\s"'<>\\]+/gi];
  for (const re of patterns) for (const match of decoded.matchAll(re)) {
    try {
      const url = new URL(match[1] || match[0], base);
      if (["https:", "http:"].includes(url.protocol)) links.add(url.href);
    } catch { /* malformed link */ }
  }
  return [...links];
}

async function resolveCareers(company, { read = readPage } = {}) {
  const domain = domainOf(company.meta?.domain);
  const queue = [...new Set([company.careersUrl, domain && `https://${domain}`].filter(Boolean))];
  const visited = new Set(), candidates = new Map(), errors = [];
  while (queue.length && visited.size < 5) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    const direct = detectAts(url);
    if (direct) { candidates.set(`${direct.ats}:${direct.slug}`, { ...direct, url }); continue; }
    try {
      const page = await read(url);
      const urls = [page.url, ...linksFrom(page.html, page.url)];
      for (const link of urls) {
        const ats = detectAts(link);
        if (ats) { candidates.set(`${ats.ats}:${ats.slug}`, { ...ats, url: link }); continue; }
        const target = new URL(link), host = domainOf(page.url);
        const related = target.hostname === host || target.hostname.endsWith(`.${host}`) || (domain && (target.hostname === domain || target.hostname.endsWith(`.${domain}`)));
        if (related && /career|\/jobs(?:\/|$)|join[-_/]?us|join[-_/]?the[-_/]?team/i.test(target.href) && !visited.has(link)) queue.push(link);
      }
    } catch (err) { errors.push(err.message); }
  }
  return { candidates: [...candidates.values()], errors };
}
module.exports = { resolveCareers, linksFrom, readPage };
