// Where the analytics API lives: clicks, likes, feedback, saved-filter reports and the
// click counter. A Lambda behind a Function URL, beside the Postgres database.
// (Accounts, sync and resume matching are same-origin, under api/.)
// Null on a local copy of the site (localhost), so a developer's clicks, likes and test
// feedback never land in the live site's numbers; every caller skips when it is null.
const LOCAL = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
export const ENDPOINT = LOCAL ? null : "https://v7ogkcujy5bcq6hhyygjrs6v5y0xygut.lambda-url.us-east-1.on.aws";
