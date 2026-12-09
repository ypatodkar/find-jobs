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

module.exports = { homepageOrigin };
