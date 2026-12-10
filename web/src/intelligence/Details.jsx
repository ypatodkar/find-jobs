import { useEffect, useRef, useState } from "react";
import { Users, BriefcaseBusiness, History, ScanSearch, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { money, Profile, RunLog } from "../components/DiscoveryResults.jsx";
import { DiscoveryForm } from "./Controls.jsx";
import { TextAction } from "./Table.jsx";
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
  const ongoing = c.runs.find((r) => ["ready", "working"].includes(r.status));
  return (
    <Drawer
      title={c.name}
      description="Company workspace"
      onClose={() => update({ company: null, tab: null })}
    >
      <div className="iw-detailbar">
        <span>{siteLink(c) || c.name}</span>
        {tag(c.status)}
      </div>
      <div className="iw-facts">
        <div>
          <small>Last enriched</small>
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
      {progress?.companyId === c.id && (
        <div role={progress.failed ? "alert" : "status"} className="iw-notice">
          {progress.message}
        </div>
      )}
      <div className="iw-detailbar">
        <Button size="sm" disabled={busy || !!ongoing} onClick={() => setConfig(true)}>
          <ScanSearch />
          Discover People
        </Button>
        {ongoing && (
          <TextAction onClick={() => update({ run: ongoing.id })}>
            View {status(ongoing.status).toLowerCase()} run
          </TextAction>
        )}
      </div>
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
          {c.people.length ? (
            <div className="iw-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Name / position</th>
                    <th>Employment</th>
                  </tr>
                </thead>
                <tbody>
                  {c.people.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <TextAction onClick={() => update({ person: p.id })}>{p.name}</TextAction>
                        <small>{p.title}</small>
                      </td>
                      <td>{tag(p.verification)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="iw-empty">
              No saved people. Select Discover People to choose roles and start a search.
            </p>
          )}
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
            <DialogDescription>Choose the roles and limits for this discovery run.</DialogDescription>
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
