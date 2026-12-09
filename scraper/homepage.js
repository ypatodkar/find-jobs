const { detectAts } = require("./ats");
const { toPlainText } = require("../shared/description");

// Publish only the homepage origin. Board-supplied URLs can contain credentials,
// private paths or query parameters that do not belong in the public feed.
function homepageOrigin(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || /^[/?#]/.test(raw) || /[\s\\]/.test(raw)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname.includes(".") && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

// Source descriptions are already normalized by toDisplayHtml. Only accept a
// homepage link the posting identifies as the employer's own.
function postingHomepage(job) {
  const origin = homepageOrigin(job.domain);
  if (!origin) return undefined;
  if (/^https?:\/\//i.test(job.url || "") && homepageOrigin(job.url) === origin && !detectAts(job.url)) return origin;
  const company = job.company.trim().toLowerCase();
  for (const [, href, text] of (job.description || "").matchAll(/<a href="([^"]+)">([\s\S]*?)<\/a>/gi)) {
    if (href !== origin && href !== origin + "/") continue;
    const label = toPlainText(text).trim().toLowerCase();
    if ((company && label === company) || label === "our website" || label === "our homepage") return origin;
  }
  return undefined;
}

module.exports = { homepageOrigin, postingHomepage };
