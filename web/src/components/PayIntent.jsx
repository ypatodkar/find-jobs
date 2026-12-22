// The "$1 a year?" question: a test of how many people would pay, with no payment.
//
// Every browser sees it once, on its next visit, before it can use the site. Either
// answer lets them through, and "yes" is told straight away that nothing is charged.
// The answer is kept in this browser (so the question never comes back) and reported
// to the analytics API: 'shown' when it first appears, then 'yes' or 'no'. No card,
// email or other detail is ever asked for.
import { useEffect, useState } from "react";
import { ENDPOINT } from "@/lib/api.js";
import { visitorId, visitorName } from "@/lib/visitor.js";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

const KEY = "vc-pay-intent";

function stored() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function store(value) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* private mode: asked again next visit */ }
}

// Pages run locally would otherwise report to the live API.
const LOCAL = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

function report(answer) {
  if (LOCAL || !ENDPOINT || !navigator.sendBeacon) return;
  try {
    navigator.sendBeacon(ENDPOINT + "/pay-intent", JSON.stringify({
      answer,
      user_id: visitorId(),
      user_name: visitorName(),
      page: location.pathname.split("/").pop() || "index.html",
    }));
  } catch { /* the answer is still kept in this browser */ }
}

export default function PayIntent() {
  // ask -> yes | no -> done
  const [step, setStep] = useState(() => (stored()?.answer ? "done" : "ask"));

  useEffect(() => {
    if (step !== "ask") return;
    const s = stored();
    if (!s?.shown) { store({ shown: Date.now() }); report("shown"); }
  }, [step]);

  const answer = (value) => {
    store({ ...stored(), answer: value, answered: Date.now() });
    report(value);
    setStep(value);
  };

  if (step === "done") return null;
  const asking = step === "ask";

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !asking) setStep("done"); }}>
      <DialogContent
        showCloseButton={false}
        className="pay-intent gap-5 sm:max-w-[420px]"
        // While asking, the question has to be answered: no Escape, no click outside.
        onEscapeKeyDown={(e) => { if (asking) e.preventDefault(); }}
        onPointerDownOutside={(e) => { if (asking) e.preventDefault(); }}
        onInteractOutside={(e) => { if (asking) e.preventDefault(); }}
        // Focus the dialog, not a button, so Enter doesn't pick an answer for anyone.
        onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.focus(); }}
      >
        {asking ? (
          <>
            <DialogHeader className="gap-3">
              <p className="text-3xl font-semibold tracking-tight">$1<span className="text-base font-normal text-muted-foreground"> / year</span></p>
              <DialogTitle className="text-lg font-semibold">Keep using Find Jobs for $1 a year</DialogTitle>
              <DialogDescription>
                A one-year subscription: every role, saved filters and résumé
                matching for the next 12 months.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button size="lg" variant="outline" className="px-4" onClick={() => answer("no")}>No thanks</Button>
              <Button size="lg" className="px-4" onClick={() => answer("yes")}>Yes, I'll pay $1</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="gap-3">
              <DialogTitle className="text-lg font-semibold">
                {step === "yes" ? "Thanks! That was $1 worth of your time." : "No problem."}
              </DialogTitle>
              <DialogDescription>
                {step === "yes"
                  ? "You won't be charged anything. Find Jobs is free for you."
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
