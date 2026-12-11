import { useEffect, useRef, useState } from "react";
import { Users, BriefcaseBusiness, History, ScanSearch, ArrowLeft, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { money, Profile, RunLog } from "../components/DiscoveryResults.jsx";
import { DiscoveryProgress } from "./DiscoveryProgress.jsx";
import { DiscoveryForm } from "./Controls.jsx";
import { TextAction } from "./Table.jsx";
import { PeopleRoster } from "./PeopleRoster.jsx";
import { siteLink, tag } from "./Directories.jsx";
import { api, traceFor, historyFor, stamp, date, safeLink, status } from "./model.js";
export function Drawer({ title, description, onClose, children }) {
  const opener = useRef(null);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="iw-drawer"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target =
            opener.current?.isConnected && opener.current !== document.body
              ? opener.current
              : document.getElementById("content");
          target?.focus({ preventScroll: true });
        }}
      >
        <div className="iw-drawerhead">
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </div>
        <div className="iw-drawerbody">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
function Person({ id }) {
  const [p, set] = useState(null),
    [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    api("/people/" + id)
      .then((v) => active && set(v))
      .catch((e) => active && fail(e.message));
    return () => {
      active = false;
    };
  }, [id]);
  return p ? <Profile p={p} /> : <p role="status">{error || "Loading profile…"}</p>;
}
export function Details({ data, q, update, busy, execute, progress, jobsMessage }) {
  const id = q.get("company"),
    c = data.byId.get(id),
    person = data.people.find((p) => p.id === q.get("person")),
    run = data.runs.find((r) => r.id === q.get("run"));
  const [config, setConfig] = useState(false);
  const openedFromRoster = useRef(null);
  const selectedPerson = q.get("person");
  useEffect(() => {
    if (selectedPerson || !openedFromRoster.current) return;
    const { companyId, personId } = openedFromRoster.current;
    openedFromRoster.current = null;
    if (companyId === id)
      document.querySelector(`.iw-drawer [data-person-id="${CSS.escape(personId)}"]`)?.focus();
  }, [id, selectedPerson]);
  useEffect(() => {
    setConfig(false);
  }, [id]);
  if (q.has("person"))
    return (
      <Drawer
        title={person?.name || "Person"}
        description={person && [person.title, person.companyName].filter(Boolean).join(" · ")}
        onClose={() => update({ person: null })}
      >
        {c && (
          <Button size="sm" variant="ghost" autoFocus onClick={() => update({ person: null })}>
            <ArrowLeft /> Back to people
          </Button>
        )}
        {person ? (
          <>
            <div>{tag(person.verification)}</div>
            <Person key={person.id} id={person.id} />
          </>
        ) : (
          <p>Profile no longer available.</p>
        )}
      </Drawer>
    );
  if (q.has("run"))
    return (
      <Drawer
        title={run ? run.companyName + " run" : "Run history"}
        description={run && stamp(run.started)}
        onClose={() => update({ run: null })}
      >
        {run ? (
          <RunLog
            key={run.id}
            run={run}
            load={historyFor}
            loadTrace={traceFor}
            busy={busy}
            resume={(r) => execute(data.byId.get(r.companyId), r.mode, null, r)}
          />
        ) : (
          <p>Run no longer available.</p>
        )}
      </Drawer>
    );
  if (!id) return null;
  if (!c)
    return (
      <Drawer title="Company unavailable" onClose={() => update({ company: null })}>
        <p>This company ID has no registry entry or saved history.</p>
      </Drawer>
    );
  const tab = q.get("tab") || "people";
  const localProgress = progress?.companyId === c.id ? progress : null;
  const live = busy && localProgress?.run;
  const ongoing = live || c.runs.find((r) => ["ready", "working"].includes(r.status));
  const current = ongoing || c.runs[0];
  const starting = busy && localProgress && !localProgress.id;
  const rosterQuery = new URLSearchParams();
  if (q.get("rosterCompany") === id) {
    for (const [k, v] of q) if (k.startsWith("people.")) rosterQuery.append(k.slice(7), v);
  }
  const clearRoster = Object.fromEntries(
    [...q.keys()].filter((k) => k.startsWith("people.") || k === "rosterCompany").map((k) => [k, null]),
  );
  function updateRoster(patch, replace) {
    const params = Object.fromEntries(Object.entries(patch).map(([k, v]) => ["people." + k, v]));
    update({ ...(!rosterQuery.size ? clearRoster : {}), rosterCompany: id, ...params }, replace);
  }
  return (
    <Drawer
      title={c.name}
      description="Company workspace"
      onClose={() => update({ ...clearRoster, company: null, tab: null })}
    >
      <div className="iw-detailbar">
        <span>{siteLink(c) || c.name}</span>
        {!ongoing && !starting && (
          <Button size="sm" disabled={busy} onClick={() => setConfig(true)}>
            <ScanSearch />
            Discover People
          </Button>
        )}
      </div>
      <div className="iw-facts">
        <div>
          <small>Last completed discovery</small>
          <strong>{date(c.last) || "—"}</strong>
        </div>
        <div>
          <small>Total spend</small>
          <strong>{money(c.cost)}</strong>
        </div>
        <div>
          <small>Employees</small>
          <strong>{c.staffCount || c.size || "—"}</strong>
        </div>
      </div>
      {localProgress?.failed && localProgress.message !== current?.error && (
        <p className="iw-notice" role="alert">
          {localProgress.message}
        </p>
      )}
      {starting ? (
        <p className="iw-notice" role="status">
          Starting discovery…
        </p>
      ) : (
        current && (
          <DiscoveryProgress
            run={current}
            driving={!!live}
            busy={busy}
            openRun={() => update({ run: current.id })}
            resume={() => execute(c, current.mode, null, current)}
          />
        )
      )}
      <Tabs value={tab} onValueChange={(v) => update({ tab: v }, true)}>
        <TabsList className="flex w-full">
          <TabsTrigger value="people">
            <Users />
            People {c.people.length}
          </TabsTrigger>
          <TabsTrigger value="jobs">
            <BriefcaseBusiness />
            Positions {c.jobs ?? "—"}
          </TabsTrigger>
          <TabsTrigger value="runs">
            <History />
            Runs {c.runs.length}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="people">
          <PeopleRoster
            data={data}
            company={c}
            q={rosterQuery}
            update={updateRoster}
            open={(personId) => {
              openedFromRoster.current = { companyId: id, personId };
              update({ person: personId });
            }}
            emptyText={
              ongoing || starting
                ? current?.mode === "comparison" || current?.reviewCandidate
                  ? "This run evaluates evidence. Directory profiles appear here after discovery or manual approval."
                  : "Matching people appear here after their profiles are scored and saved."
                : current
                  ? "Open the run details to inspect the discovery results."
                  : "Choose Discover People to search for roles at this company."
            }
          />
        </TabsContent>
        <TabsContent value="jobs">
          {jobsMessage && <p role="status">{jobsMessage}</p>}
          {c.positions.map((j) => (
            <div className="iw-listrow" key={j.job_id || j.url}>
              <a className="iw-link" href={safeLink(j.url) || undefined} target="_blank" rel="noreferrer">
                {j.title} <ArrowUpRight size={12} />
              </a>
              <span>{j.city}</span>
            </div>
          ))}
          {!jobsMessage && !c.positions.length && <p className="iw-empty">No open positions in Find Jobs.</p>}
        </TabsContent>
        <TabsContent value="runs">
          {c.runs.map((r) => (
            <div className="iw-listrow" key={r.id}>
              <TextAction onClick={() => update({ run: r.id })}>
                {stamp(r.started)} · {r.mode}
              </TextAction>
              {tag(status(r.status))}
            </div>
          ))}
          {!c.runs.length && <p className="iw-empty">No discovery runs yet.</p>}
        </TabsContent>
      </Tabs>
      <Dialog open={config} onOpenChange={setConfig}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Discover people at {c.name}</DialogTitle>
            <DialogDescription>
              Choose roles and limits. Discovery searches for people, extracts public profile details and
              saves relevant matches.
            </DialogDescription>
          </DialogHeader>
          <DiscoveryForm
            data={data}
            busy={busy}
            onStart={(mode, form) => {
              setConfig(false);
              execute(c, mode, form);
            }}
          />
        </DialogContent>
      </Dialog>
    </Drawer>
  );
}
