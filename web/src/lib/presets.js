// Saved filters, in this browser (localStorage "vc-directory-filters"), shareable as a
// ?f= link. Changes are announced as "presets-change" for lib/auth.js to copy to a
// signed-in account.
import { useSyncExternalStore } from "react";
import { ENDPOINT } from "./api.js";
import { visitorId, visitorName } from "./visitor.js";
import { cleanFilters, cleanPresets, LIMIT_FILTERS as MAX, LIMIT_LINK, LIMIT_NAME as MAX_NAME } from "./browser-data.js";

const KEY = "vc-directory-filters";
export { MAX_NAME };

function read() {
  try {
    // A local list isn't a transfer fragment or an account upload. Preserve it
    // at the established 50-preset limit without a transport size cutoff.
    return cleanPresets(JSON.parse(localStorage.getItem(KEY))) || [];
  } catch {
    return [];
  }
}

let items = read();
let persistent = true;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

// `fromSync` marks a write that came from a signed-in account; every other write is
// announced as "presets-change" for auth.js to copy to the account.
function write(fromSync) {
  // An empty list is always written: it fits when storage is full, and signing out must
  // not leave an earlier list behind.
  if (persistent || !items.length) {
    try { localStorage.setItem(KEY, JSON.stringify(items)); persistent = true; } catch { persistent = false; }
  }
  try { dispatchEvent(new CustomEvent(fromSync ? "presets-sync" : "presets-change")); } catch { /* no DOM */ }
  emit();
}

if (typeof window !== "undefined") {
  addEventListener("storage", (e) => { if (e.key === KEY) { items = read(); emit(); } });
}

// Which slices get saved, for the site owner: no identifier beyond the browser's id.
function report(action, name, filters) {
  if (!navigator.sendBeacon) return;
  try {
    navigator.sendBeacon(ENDPOINT + "/filter", JSON.stringify({
      action, user_id: visitorId(), user_name: visitorName(), name: name || null, filters: filters || {},
      page: location.pathname.split("/").pop() || "index.html", firm: new URLSearchParams(location.search).get("id"),
    }));
  } catch { /* never blocks saving */ }
}

const uid = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clip = (s) => { s = String(s || ""); return s.length > MAX_NAME ? s.slice(0, MAX_NAME - 1) + "…" : s; };

export const presets = {
  all: () => items,
  get: (id) => items.find((p) => p.id === id) || null,
  save(name, filters) {
    const p = { id: uid(), name: String(name || "").slice(0, MAX_NAME) || "Saved filter", filters, createdAt: Date.now() };
    items = [...items, p].slice(-MAX);
    write();
    report("save", p.name, filters);
    return p;
  },
  rename(id, name) {
    items = items.map((p) => (p.id === id ? { ...p, name: String(name || "").slice(0, MAX_NAME) || p.name } : p));
    write();
  },
  remove(id) {
    const n = items.length;
    items = items.filter((p) => p.id !== id);
    if (items.length !== n) write();
  },
  replaceAll(list) {
    if (!Array.isArray(list)) return;
    items = cleanPresets(list) || [];
    write(true);
  },
};

export function usePresets() {
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => items);
}

// ---- links: base64url of the JSON, via TextEncoder for non-Latin1 names ----
export function encode(filters) {
  const bytes = new TextEncoder().encode(JSON.stringify(filters));
  // Match decode's aggregate budget. Never silently emit a partial selection.
  if (bytes.length > Math.floor(LIMIT_LINK * 3 / 4)) {
    throw new RangeError("These filters are too large for an encoded link.");
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decode(s) {
  try {
    if (typeof s !== "string" || s.length > LIMIT_LINK) return null;
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    return cleanFilters(out);
  } catch {
    return null; // a mangled link loads the normal page
  }
}

/** Whether a saved preset is the view on screen. */
export function same(a, b) {
  if (!a || !b) return false;
  if ((a.query || "").trim() !== (b.query || "").trim()) return false;
  if (a.range !== b.range || a.salary !== b.salary || a.sort !== b.sort) return false;
  const keys = (x) => Object.keys(x.selected || {}).filter((k) => (x.selected[k] || []).length);
  const ka = keys(a), kb = keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => {
    const x = a.selected[k] || [], y = b.selected[k] || [];
    if (x.length !== y.length) return false;
    const xs = [...x].sort(), ys = [...y].sort();
    return xs.every((v, i) => v === ys[i]);
  });
}

// A suggested name: one thing, most specific first — the search, then company,
// investor, role, level, industry, city, size, stage; then pay, date, order, context.
const NAME_ORDER = ["company", "firm", "role", "seniority", "career", "industry", "city", "size", "stage"];
const SORT_NAMES = { count: "Most roles", company: "Company A–Z", title: "Title A–Z", salary: "Highest salary", oldest: "Oldest roles" };

export function describe(filters, { labelFor, salaryLabel, rangeLabel, contextLabel }) {
  const q = (filters.query || "").trim();
  if (q) return clip(q);
  for (const key of NAME_ORDER) {
    const vals = (filters.selected || {})[key];
    if (!vals || !vals.length) continue;
    const first = labelFor(key, vals[0]);
    return clip(vals.length > 1 ? `${first} +${vals.length - 1}` : first);
  }
  if (filters.salary && filters.salary !== "all") return clip(salaryLabel(filters.salary));
  if (filters.range && filters.range !== "all") return clip(rangeLabel(filters.range));
  const mode = SORT_NAMES[filters.sort] || "";
  const context = contextLabel ? String(contextLabel).trim() : "";
  if (context && mode) return clip(`${context} · ${mode}`);
  if (context) return clip(`${context} roles`);
  return mode || "All roles";
}
