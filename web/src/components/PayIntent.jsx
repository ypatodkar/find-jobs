// The "$1 a year?" question: a test of how many people would pay, with no payment.
//
// Every browser sees it once, on its next visit, before it can use the site. "Yes"
// is told straight away that nothing is charged. What "no" does depends on whether
// this browser had used the site before the question first appeared:
//
//   new visitors      "No thanks", and they're through.
//   returning ones    "No, I'll give feedback instead": a short note, sent as site
//                     feedback (page "pay-intent"), is what lets them through, free
//                     for a year. Back returns to the two choices.
//
// The answer is kept in this browser (so the question never comes back) and reported
// to the analytics API: 'shown' when it first appears, then 'yes' or 'no' ('no' for a
// returning visitor only once the feedback has gone). No card, email or other payment
// detail is ever asked for.
import { useEffect, useRef, useState } from "react";
import { ENDPOINT } from "@/lib/api.js";
import { visitorId, visitorName } from "@/lib/visitor.js";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

const KEY = "vc-pay-intent";
const MIN_FEEDBACK = 10;
const MAX_FEEDBACK = 4000;

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function stored() {
  return read(KEY) || null;
}
function store(value) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* private mode: asked again next visit */ }
}

// Has this browser used the site before? Anything it keeps from earlier visits counts:
// opened roles, saved filters, saved jobs. A visitor id counts too, but only before
// the question's own 'shown' report mints one, so it is checked at first show only.
function usedBefore({ beforeShown }) {
  const seen = read("vc-directory-seen");
  if (seen && typeof seen === "object" && Object.keys(seen).length) return true;
  for (const k of ["vc-directory-filters", "find-jobs-saved"]) {
    const v = read(k);
    if (Array.isArray(v) && v.length) return true;
  }
  if (beforeShown) {
    const me = read("vc-directory-visitor");
    if (me && typeof me.id === "string") return true;
  }
  return false;
}

// Decided once, when the question first appears, and kept with it; a browser shown the
// question before this existed is judged by what it has kept.
function returningVisitor() {
  const s = stored();
  if (s && typeof s.returning === "boolean") return s.returning;
  return usedBefore({ beforeShown: !s?.shown });
}

// Pages run locally would otherwise report to the live API.
const LOCAL = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const page = () => location.pathname.split("/").pop() || "index.html";

function report(answer) {
  if (LOCAL || !ENDPOINT || !navigator.sendBeacon) return;
  try {
    navigator.sendBeacon(ENDPOINT + "/pay-intent", JSON.stringify({
      answer, user_id: visitorId(), user_name: visitorName(), page: page(),
    }));
  } catch { /* the answer is still kept in this browser */ }
}

// Not a beacon: the visitor waits for it, and a failure is shown, not swallowed.
async function sendFeedback(message) {
  if (LOCAL) { console.info("[pay-intent] feedback not sent from a local page:", message); return; }
  const r = await fetch(ENDPOINT + "/feedback", {
    method: "POST",
    body: JSON.stringify({
      topic: "other",
      message: message.slice(0, MAX_FEEDBACK),
      user_id: visitorId(),
      user_name: visitorName(),
      page: "pay-intent",
    }),
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
}

export default function PayIntent() {
  // ask -> yes | no | feedback -> (feedback sent) thanks -> done
  const [step, setStep] = useState(() => (stored()?.answer ? "done" : "ask"));
  const [returning] = useState(returningVisitor);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(false);
  const box = useRef(null);

  useEffect(() => {
    if (step !== "ask") return;
    const s = stored();
    if (!s?.shown) { store({ shown: Date.now(), returning }); report("shown"); }
    else if (typeof s.returning !== "boolean") store({ ...s, returning });
  }, [step, returning]);

  useEffect(() => { if (step === "feedback") box.current?.focus(); }, [step]);

  const answer = (value, next = value) => {
    store({ ...stored(), answer: value, answered: Date.now() });
    report(value);
    setStep(next);
  };

  const submit = async (e) => {
    e.preventDefault();
    const message = text.trim();
    if (busy || message.length < MIN_FEEDBACK) return;
    setBusy(true);
    setError("");
    try {
      await sendFeedback(message);
      store({ ...stored(), feedback: Date.now() });
      answer("no", "thanks");
    } catch {
      setFailed(true);
      setError("That didn't send. Please try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  if (step === "done") return null;
  // Until they're through, the dialog has to be answered: no Escape, no click outside.
  const locked = step === "ask" || step === "feedback";
  const block = (e) => { if (locked) e.preventDefault(); };
  const short = text.trim().length < MIN_FEEDBACK;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !locked) setStep("done"); }}>
      <DialogContent
        showCloseButton={false}
        className="pay-intent gap-5 sm:max-w-[440px]"
        onEscapeKeyDown={block}
        onPointerDownOutside={block}
        onInteractOutside={block}
        // Focus the dialog, not a button, so Enter doesn't pick an answer for anyone.
        onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.focus(); }}
      >
        {step === "ask" && (
          <>
            <DialogHeader className="gap-3">
              <p className="text-3xl font-semibold tracking-tight">$1<span className="text-base font-normal text-muted-foreground"> / year</span></p>
              <DialogTitle className="text-lg font-semibold">Keep using Find Jobs for $1 a year</DialogTitle>
              <DialogDescription>
                A one-year subscription: every role, saved filters and résumé
                matching for the next 12 months.
              </DialogDescription>
            </DialogHeader>
            {returning ? (
              <div className="flex flex-col gap-2">
                <Button size="lg" className="px-4" onClick={() => answer("yes")}>Yes, I'll pay $1</Button>
                <Button size="lg" variant="outline" className="h-auto min-h-10 flex-col gap-0.5 px-4 py-2 whitespace-normal"
                  onClick={() => setStep("feedback")}>
                  <span>No, I'll give feedback instead</span>
                  <span className="text-xs font-normal text-muted-foreground">Write a short note and use it free for a year</span>
                </Button>
              </div>
            ) : (
              <DialogFooter>
                <Button size="lg" variant="outline" className="px-4" onClick={() => answer("no")}>No thanks</Button>
                <Button size="lg" className="px-4" onClick={() => answer("yes")}>Yes, I'll pay $1</Button>
              </DialogFooter>
            )}
          </>
        )}

        {step === "feedback" && (
          <form onSubmit={submit} className="grid gap-5">
            <DialogHeader className="gap-2">
              <DialogTitle className="text-lg font-semibold">Tell us how to make Find Jobs better</DialogTitle>
              <DialogDescription>
                What's missing, what's annoying, what you'd pay for. Send it and
                Find Jobs is free for you for a year.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Textarea ref={box} rows={4} maxLength={MAX_FEEDBACK} value={text} readOnly={busy}
                onChange={(e) => { setText(e.target.value); setError(""); }}
                className="max-h-56 min-h-24 resize-y" aria-label="Your feedback"
                aria-invalid={error ? true : undefined}
                placeholder="A company you'd like added, a filter that confused you…" />
              <p className={"min-h-4 text-xs " + (error ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
                {error || (short ? `At least ${MIN_FEEDBACK} characters.` : "")}
              </p>
            </div>
            <DialogFooter className="sm:justify-between">
              {failed ? (
                // A network problem shouldn't lock anyone out of the site.
                <Button type="button" variant="ghost" size="lg" className="px-3" onClick={() => answer("no", "done")}>Continue without sending</Button>
              ) : (
                <Button type="button" variant="ghost" size="lg" className="px-3" disabled={busy}
                  onClick={() => { setStep("ask"); setError(""); }}>Back</Button>
              )}
              <Button type="submit" size="lg" className="px-4" disabled={busy || short}>
                {busy ? "Sending…" : "Send and continue"}
              </Button>
            </DialogFooter>
          </form>
        )}

        {(step === "yes" || step === "no" || step === "thanks") && (
          <>
            <DialogHeader className="gap-3">
              <DialogTitle className="text-lg font-semibold">
                {step === "yes" ? "Thanks! That was $1 worth of your time."
                  : step === "thanks" ? "Thanks for the feedback!" : "No problem."}
              </DialogTitle>
              <DialogDescription>
                {step === "yes" ? "You won't be charged anything. Find Jobs is free for you."
                  : step === "thanks" ? "Find Jobs is free for you for the next year."
                  : "Find Jobs is still free for you."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button size="lg" className="px-4" autoFocus onClick={() => setStep("done")}>Continue to Find Jobs</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
