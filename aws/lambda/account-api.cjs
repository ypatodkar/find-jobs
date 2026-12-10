// Shared authenticated API for the local dev server and the production Lambda.
const { isDeepStrictEqual } = require('node:util');
const { createStore, poolFromEnv } = require('./match-store.cjs');
const { createAccountStore } = require('./account-store.cjs');
const { createUsageStore, isUnlimited } = require('./usage-store.cjs');
const { verifyGoogleIdToken } = require('./google-id.cjs');
const { createFileStore, readUpload, keyFor } = require('./file-store.cjs');
const { toPlainText } = require('../../shared/description');
const { adminAccount } = require("./intelligence/domain.cjs");
const { createIntelligenceApi } = require("./intelligence/api.cjs");
const jev = require('../../shared/jev');

function createAccountApi({ getDescription, env = process.env, localDiscoveryAccess }) {
  const jobDescription = getDescription;
  const MAX_BODY = 256 * 1024;
  // A resume upload carries its original file, base64, up to 4 MB (file-store.cjs);
  // the Lambda Function URL itself refuses requests over 6 MB.
  const MAX_UPLOAD_BODY = 5.8 * 1024 * 1024;
  const COOKIE = "fj_session";
  let budget;
  const inFlight = new Map();
  let pool = null;
  let store = null;
  let accounts = null;
  const db = () => pool || (pool = poolFromEnv(env));
  const intelligence = createIntelligenceApi(db, env);
  const matchStore = () => store || (store = createStore(db()));
  const accountStore = () => accounts || (accounts = createAccountStore(db()));
  let usage = null;
  const usageStore = () => usage || (usage = createUsageStore(db(), env));
  let files = null;
  const fileStore = () => (files === null ? (files = createFileStore(env) || false) : files) || null;
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
        reject(httpError(415, "Requests must be JSON."));
        return;
      }
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) {
          reject(httpError(413, "That request is too large."));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { reject(httpError(400, "The request was not valid JSON.")); }
      });
      req.on("error", reject);
    });
  }

  function sessionToken(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
    try { return m ? decodeURIComponent(m[1]) : null; }
    catch { return null; }
  }

  function sessionCookie(req, token, maxAge) {
    // Secure only over HTTPS: the dev server is plain http on localhost, where a Secure
    // cookie would never be sent back.
    const secure = req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted ? "; Secure" : "";
    return `${COOKIE}=${token ? encodeURIComponent(token) : ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? maxAge : 0}${secure}`;
  }

  async function requireAccount(req) {
    const account = await accountStore().fromSession(sessionToken(req));
    if (!account) throw httpError(401, "Sign in with Google to use resume matching.");
    return account;
  }

  function currentBudget() {
    const hour = Math.floor(Date.now() / 3600000);
    if (budget?.hour !== hour) budget = { hour, used: 0, byAccount: new Map(), pendingSaves: new Map(), creditedVersions: new Set() };
    return budget;
  }

  function reserveModelCall(accountId, reservations) {
    const bucket = currentBudget();
    const limit = Number(env.MATCH_HOURLY_BUDGET) || 200;
    if (bucket.used >= limit) throw httpError(429, "The hourly limit for resume matching has been reached. Please try again later.");

    // Cap one account's unfinished model calls to a quarter of this instance's
    // hourly pool. A completed match frees its account reservations; successful
    // calls in a failed match continue to count until the UTC hour changes.
    const used = bucket.byAccount.get(accountId) || 0;
    if (used >= Math.ceil(limit / 4)) {
      throw httpError(429, "Too many résumé checks are unfinished this hour. Please try again after the next hour.");
    }
    bucket.used++;
    function releaseAccountSlot() {
      if (!reservations.delete(releaseAccountSlot)) return;
      const remaining = bucket.byAccount.get(accountId) - 1;
      if (remaining) bucket.byAccount.set(accountId, remaining);
      else bucket.byAccount.delete(accountId);
    }
    bucket.byAccount.set(accountId, used + 1);
    reservations.add(releaseAccountSlot);
    return () => { bucket.used--; releaseAccountSlot(); };
  }

  async function handleMatch(account, body, requestId) {
    const resumeId = body?.resume_id;
    const jobId = typeof body?.job_id === "string" ? body.job_id : "";
    const title = typeof body?.title === "string" ? body.title.slice(0, 300) : "";
    if (!jobId || jobId.length > 300) throw httpError(400, "No job was given to compare against.");
    const store = matchStore();
    const job = await jobDescription(jobId);

    const key = JSON.stringify([account.id, resumeId, jobId, job.hash, title]);
    const currentVersion = { rubric: jev.RUBRIC_VERSION, descHash: job.hash };
    function reconcileSavedVersion(stored, pending) {
      if (!pending || stored.checkedAt < pending.checkedAt) return;
      const bucket = currentBudget();
      if (bucket.pendingSaves.get(key) !== pending) return;
      const sameResult = stored.checkedAt === pending.checkedAt &&
        Object.entries(pending.assessment).every(([field, value]) => isDeepStrictEqual(value, stored[field]));
      // A newer durable version supersedes a lost acknowledgement. It can
      // retire at most one ambiguous attempt, even across different titles.
      const version = JSON.stringify([account.id, resumeId, jobId, stored.checkedAt]);
      if (sameResult || (stored.checkedAt > pending.checkedAt && !bucket.creditedVersions.has(version))) {
        if (!sameResult && pending.reservations.size) bucket.creditedVersions.add(version);
        for (const release of pending.reservations) release();
      }
      bucket.pendingSaves.delete(key);
    }
    if (!body.force || currentBudget().pendingSaves.has(key)) {
      const stored = await store.getMatch(account.id, resumeId, jobId, currentVersion);
      const pending = currentBudget().pendingSaves.get(key);
      if (stored && !stored.stale && (!body.force || (pending && stored.checkedAt >= pending.checkedAt))) {
        reconcileSavedVersion(stored, pending);
        return stored;
      }
    }
    const resume = await store.body(account.id, resumeId); // also proves the resume is theirs
    if (!env.TYPESAFE_API_KEY) throw httpError(503, "Resume matching is not configured on this server.");
    if (toPlainText(job.html).length < 80) throw httpError(422, "This job has no description to compare against.");

    // Concurrent retries of the same inputs share one debit, assessment and save.
    if (inFlight.has(key)) return inFlight.get(key);
    const work = analyzeAndSave().finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;

    async function analyzeAndSave() {
      const pending = currentBudget().pendingSaves.get(key);
      if (pending) {
        const saved = await store.saveMatch(resumeId, jobId, pending.assessment, job.hash, pending.checkedAt);
        if (saved) for (const release of pending.reservations) release();
        // Read the winner and its feedback, including when the original write
        // committed but its acknowledgement was lost.
        const current = await store.getMatch(account.id, resumeId, jobId, currentVersion);
        if (current && !current.stale) {
          reconcileSavedVersion(current, pending);
          return current;
        }
        currentBudget().pendingSaves.delete(key);
        throw httpError(409, "This analysis changed. Please try again.");
      }
      // Reserve before the daily debit, then hand the slot to Jev on its first call.
      const reservations = new Set();
      let firstSlot = reserveModelCall(account.id, reservations);
      const chargedAt = Date.now();
      let allowance;
      try {
        allowance = await usageStore().take(account.id, chargedAt, { unlimited: isUnlimited(account, env) });
        const assessment = await jev.assess(resume, { job_id: jobId, title, html: job.html }, {
          requestId,
          reserveModelCall(fallback) {
            if (fallback) return reserveModelCall(account.id, reservations);
            const release = firstSlot;
            firstSlot = null;
            return release;
          },
        });
        const checkedAt = Date.now();
        let saved;
        try {
          saved = await store.saveMatch(resumeId, jobId, assessment, job.hash, checkedAt);
        } catch (err) {
          currentBudget().pendingSaves.set(key, { assessment, reservations, checkedAt });
          throw err;
        }
        if (!saved) throw httpError(409, "A newer analysis was saved. Please reload it.");
        for (const release of reservations) release();
        return { ...saved, usage: allowance };
      } catch (err) {
        if (allowance) await usageStore().refund(account.id, chargedAt).catch(() => {});
        throw err;
      } finally {
        firstSlot?.();
      }
    }
  }

  // Returns [status, body, headers?] for every /api/auth, /api/sync, /api/resumes and
  // /api/match request.
  async function handleAccountApi(req, route, query) {
    const m = req.method;

    if (route.startsWith("/api/admin/intelligence/")) {
      if (!localDiscoveryAccess?.(req)) {
        const account = adminAccount(await accountStore().fromSession(sessionToken(req)), env);
        if (!account) throw httpError(401, "Sign in with Google to open company intelligence.");
        if (!account.isAdmin) throw httpError(403, "Administrator access is required.");
      }
      if (m !== "GET" && req.headers["sec-fetch-site"] === "cross-site") throw httpError(403, "Cross-site requests are disabled.");
      const body = m === "GET" ? null : await readBody(req, 16 * 1024);
      if (m !== "GET" && (!body || typeof body !== "object" || Array.isArray(body))) throw httpError(400, "Invalid request.");
      return [200, await intelligence(m, route.slice("/api/admin/intelligence".length), query, body), {"cache-control":"private, no-store"}];
    }
    if (route === "/api/auth/config" && m === "GET") {
      if (localDiscoveryAccess?.(req)) return [200, { clientId: null, localDiscovery: true }];
      return [200, { clientId: env.GOOGLE_CLIENT_ID || null }];
    }
    if (route === "/api/auth/me" && m === "GET") return [200, { account: adminAccount(await accountStore().fromSession(sessionToken(req)), env) }];
    if (route === "/api/auth/google" && m === "POST") {
      const b = await readBody(req);
      const claims = await verifyGoogleIdToken(b?.credential, env.GOOGLE_CLIENT_ID);
      const r = await accountStore().signIn(claims, b?.visitor, { seen: b?.seen, filters: b?.filters, saved: b?.saved });
      const { token, maxAge, ...out } = r;
      return [200, { ...out, account: adminAccount(out.account, env) }, { "set-cookie": sessionCookie(req, token, maxAge) }];
    }
    if (route === "/api/auth/logout" && m === "POST") {
      await readBody(req);
      await accountStore().signOut(sessionToken(req));
      return [200, { ok: true }, { "set-cookie": sessionCookie(req, null) }];
    }

    if (route === "/api/company-suggestions") {
      if (m !== "POST") return [405, { error: "Use POST to send a suggestion." }, { allow: "POST" }];
      const b = await readBody(req, 32 * 1024);
      const field = (key, limit) => {
        const value = b?.[key];
        if (value == null || value === "") return null;
        if (typeof value !== "string" || value.length > limit || value.includes("\0")) {
          throw httpError(400, `Invalid ${key.replaceAll("_", " ")}.`);
        }
        return value.trim() ? value : null;
      };
      const id = field("id", 36), visitor = field("visitor_id", 36);
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
      if (!uuid.test(id) || !uuid.test(visitor)) throw httpError(400, "Missing submission or browser ID.");
      const company = field("company_name", 200), url = field("submitted_url", 2048);
      const message = field("message", 4096);
      const notes = message ?? field("notes", 2000);
      if (!company && !url && !message) throw httpError(400, "Enter a company name, a link, or a short suggestion.");
      if (url) {
        let parsed;
        const link = url.trim();
        try { parsed = new URL(/^[\w+.-]+:/.test(link) ? link : "https://" + link); } catch { /* invalid */ }
        if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname.includes(".") || parsed.username || parsed.password || /\s/.test(link)) {
          throw httpError(400, "Enter a website, careers page, or job posting link.");
        }
      }
      const rawCountry = req.headers["cloudfront-viewer-country"];
      const country = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX" ? rawCountry : null;
      const account = await accountStore().fromSession(sessionToken(req));
      await db().query(
        `INSERT INTO company_suggestions (id, company_name, submitted_url, notes, visitor_id, visitor_name,
           account_id, country, page, firm, list_view, locale, timezone, user_agent, list_country)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (id) DO NOTHING`,
        [id, company, url, notes, visitor, field("visitor_name", 80), account?.id || null,
          country, field("page", 128) || "/", field("firm", 160), field("list_view", 20), field("locale", 80),
          field("timezone", 100), req.headers["user-agent"]?.slice(0, 512) || null, ["US", "IN"].includes(b.list_country) ? b.list_country : null]
      );
      return [200, { saved: true }];
    }

    const account = await requireAccount(req);

    if (route === "/api/match/usage" && m === "GET") return [200, { usage: await usageStore().usage(account.id, Date.now(), { unlimited: isUnlimited(account, env) }) }];
    // Feedback that unlocks more checks once today's are used up (usage-store.cjs).
    // Not /api/match/feedback: that is the per-analysis thumbs up/down review.
    if (route === "/api/match/unlock" && m === "POST") {
      const b = await readBody(req);
      return [200, { usage: await usageStore().feedback(account.id, { rating: b?.rating, message: b?.message, jobId: b?.job_id }) }];
    }

    if (route === "/api/sync" && m === "GET") return [200, await accountStore().getSync(account.id)];
    if (route === "/api/sync/seen" && m === "POST") {
      await accountStore().addSeen(account.id, (await readBody(req))?.seen);
      return [200, { ok: true }];
    }
    if (route === "/api/sync/saved" && m === "PUT") {
      await accountStore().putSaved(account.id, (await readBody(req))?.items);
      return [200, { ok: true }];
    }
    if (route === "/api/sync/filters" && m === "PUT") {
      await accountStore().putFilters(account.id, (await readBody(req))?.items);
      return [200, { ok: true }];
    }
    if (route === "/api/resumes" && m === "GET") return [200, { resumes: await matchStore().list(account.id) }];
    // The original file and the text the browser extracted from it arrive together.
    // The file is stored first, under the id the row will have; if the row then cannot
    // be written, the file is removed again, so no file is ever kept without its row.
    if (route === "/api/resumes" && m === "POST") {
      const b = await readBody(req, MAX_UPLOAD_BODY);
      const store = matchStore();
      const upload = b?.file && fileStore() ? readUpload(b.file) : null;
      const id = store.newId();
      const file = upload ? { key: keyFor(account.id, id, upload.ext), type: upload.type, size: upload.size } : null;
      if (file) await fileStore().put(file.key, upload.bytes, file.type);
      try {
        return [200, { resume: await store.add(account.id, b?.visitor, { id, label: b?.label, fileName: b?.fileName, body: b?.text, file }) }];
      } catch (err) {
        if (file) await fileStore().remove(file.key).catch(() => {});
        throw err;
      }
    }
    // The row stays (soft delete); its file is tagged so the bucket erases it in 30 days.
    // A failed tag does not undo the delete the person asked for, but it is logged,
    // since that file would then be kept indefinitely.
    if (route.startsWith("/api/resumes/") && m === "DELETE") {
      const key = await matchStore().remove(account.id, decodeURIComponent(route.slice("/api/resumes/".length)));
      if (key && fileStore()) await fileStore().markDeleted(key).catch((err) => console.error(`Could not mark ${key} deleted: ${err.message}`));
      return [200, { ok: true }];
    }
    if (route === "/api/match" && m === "GET") {
      const jobId = query.get("job") || "";
      const job = await jobDescription(jobId);
      const stored = await matchStore().getMatch(account.id, query.get("resume"), jobId, { rubric: jev.RUBRIC_VERSION, descHash: job.hash });
      return [200, stored && stored.stale ? { match: null, stale: stored } : { match: stored }];
    }
    if (route === "/api/match/feedback" && m === "POST") {
      return [200, { feedback: await matchStore().reviewMatch(account.id, await readBody(req)) }];
    }
    if (route === "/api/match" && m === "POST") return [200, await handleMatch(account, await readBody(req), req.requestId)];
    throw httpError(404, "Not found.");
  }

  return { handle: handleAccountApi, migrate: (sql) => db().query(sql), backfillRejected: () => require("./intelligence/rejected.cjs").backfillRejected(db()), close: () => pool?.end() };
}
module.exports = { createAccountApi };
