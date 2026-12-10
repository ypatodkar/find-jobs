const path = require("node:path");
const fs = require("node:fs/promises");
const root = path.join(__dirname, "../../..");
const { normalize, digest } = require("./domain.cjs");
const registryKey = "_scraper/company-directory.json";
function project(state) {
  return Object.values(state.companies).map((c) => ({
    id: c.id,
    name: c.company,
    domain: c.meta?.domain || null,
    size: c.meta?.size || null,
    staffCount: c.meta?.staffCount ?? null,
  }));
}
// Some board-only listings precede their registry entry. Give each distinct
// published name/domain pair a stable ID while the board is being discovered.
async function addListedCompanies(directory, file) {
  let results;
  try {
    results = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return directory;
    throw e;
  }
  const names = new Map();
  for (const company of directory) {
    const name = normalize(company.name);
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(normalize(company.domain));
  }
  const extra = new Map();
  for (const firm of Object.values(results.firms || {})) {
    for (const job of firm.jobs || []) {
      const name = normalize(job.company),
        domain = normalize(job.domain);
      const registered = names.get(name);
      if (!name || (registered && (!domain || registered.has(domain) || registered.has("")))) continue;
      const id = "listed:" + digest(JSON.stringify([name, domain]));
      extra.set(id, { id, name: job.company, domain: job.domain || null });
    }
  }
  return directory.concat([...extra.values()]);
}
function createDirectory(env) {
  let cache,
    until = 0;
  return async () => {
    if (cache && Date.now() < until) return cache;
    let directory;
    if (env.INTELLIGENCE_REGISTRY_BUCKET) {
      const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
      const s3 = new S3Client({});
      try {
        const res = await s3.send(
          new GetObjectCommand({ Bucket: env.INTELLIGENCE_REGISTRY_BUCKET, Key: registryKey }),
        );
        directory = JSON.parse(await res.Body.transformToString());
      } catch (e) {
        if (e.name !== "NoSuchKey") throw e;
      } finally {
        s3.destroy();
      }
    }
    if (!directory) {
      try {
        directory = project(
          JSON.parse(await fs.readFile(path.join(root, "data/scraper-state.json"), "utf8")),
        );
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
        directory = project(require("../../../config/companies.json"));
      }
      directory = await addListedCompanies(directory, path.join(root, "data/results.json"));
    }
    cache = directory;
    until = Date.now() + 300000;
    return cache;
  };
}
module.exports = { createDirectory, project, addListedCompanies, registryKey };
