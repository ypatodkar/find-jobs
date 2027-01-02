// Whose saved jobs, saved filters and opened history this browser is holding
// (localStorage "find-jobs-records-owner"): an account's id, or nothing when a visitor
// made them while signed out. Only a visitor's own records may join the account that
// signs in next; lib/auth.js decides, and clears the rest.
const KEY = "find-jobs-records-owner";

function read() {
  try { return localStorage.getItem(KEY) || null; } catch { return null; }
}

let owner = read();
let stored = true; // false once the marker could not be written: this page's copy counts
const listeners = new Set();

if (typeof window !== "undefined") {
  // A null key is the whole storage being cleared.
  addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    owner = read();
    listeners.forEach((fn) => fn(owner));
  });
  // The Back button can bring a page back just as it was left, without the events it
  // missed: one from before a sign-out would still hold that account's records.
  addEventListener("pageshow", (e) => { if (e.persisted && read() !== owner) location.reload(); });
}

// Read afresh, as another tab may have changed it a moment ago.
export const recordsOwner = () => (stored ? read() : owner);

/** Returns false when the marker could not be stored, so a later visit would not see it. */
export function setRecordsOwner(id) {
  owner = id || null;
  try {
    if (owner) localStorage.setItem(KEY, owner); else localStorage.removeItem(KEY);
    stored = true;
  } catch {
    stored = false;
  }
  return stored;
}

/** Hear another tab sign in or out. */
export function onOwnerChangedElsewhere(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
