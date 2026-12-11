import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Building2,
  ChartNoAxesCombined,
  ChevronRight,
  Compass,
  History,
  LayoutDashboard,
  LockKeyhole,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Users,
} from "lucide-react";
import { mount } from "./boot.jsx";
import { useAuth } from "./lib/auth.js";
import { loadJobs } from "./lib/jobs.js";
import SiteHeader from "./components/SiteHeader.jsx";
import { AccountSlot } from "./components/Account.jsx";
import { ThemeToggle } from "./components/HeaderExtras.jsx";
import { api, changeURL, indexWorkspace, monthUTC, parseRoute, sections } from "./intelligence/model.js";
import { PeopleDirectory } from "./intelligence/Rejected.jsx";
import { Companies, Runs } from "./intelligence/Directories.jsx";
import { phases } from "./intelligence/DiscoveryProgress.jsx";
import { Details } from "./intelligence/Details.jsx";
import { monthly, Overview, Usage } from "./intelligence/Insights.jsx";
import { Spending } from "./intelligence/Controls.jsx";
import "./styles/intelligence.css";

const icons = {
  overview: LayoutDashboard,
  companies: Building2,
  people: Users,
  runs: History,
  usage: ChartNoAxesCombined,
  settings: Settings2,
};
function Workspace({ local }) {
  const [{ q, section }, setRoute] = useState(parseRoute),
    [raw, setRaw] = useState(null),
    [error, setError] = useState(""),
    [collapsed, collapse] = useState(() => localStorage.getItem("intelligence-rail") === "closed");
  const [jobData, setJobs] = useState({ jobs: [], complete: false }),
    [jobsMessage, jobStatus] = useState("Loading open positions…");
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(null);
  const alive = useRef(true),
    lock = useRef(false),
    views = useRef({}),
    serial = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++serial.current;
    try {
      const next = await api("/workspace");
      if (alive.current && n === serial.current) {
        setRaw(next);
        setError("");
      }
    } catch (e) {
      if (alive.current && n === serial.current) setError(e.message);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    refresh();
    const pop = () => setRoute(parseRoute());
    window.addEventListener("popstate", pop);
    return () => {
      alive.current = false;
      window.removeEventListener("popstate", pop);
    };
  }, [refresh]);
  const [needJobs, setNeedJobs] = useState(section === "companies");
  useEffect(() => {
    if (section === "companies") setNeedJobs(true);
  }, [section]);
  useEffect(() => {
    if (!needJobs) return;
    let active = true;
    Promise.allSettled([loadJobs(), loadJobs("api/in/all-jobs.json")]).then((res) => {
      if (!active) return;
      const ok = res.filter((x) => x.status === "fulfilled");
      setJobs({ jobs: ok.flatMap((x) => x.value), complete: ok.length === 2 });
      jobStatus(
        ok.length === 2
          ? ""
          : ok.length
            ? "Some position listings could not be loaded."
            : "Position listings are unavailable.",
      );
    });
    return () => {
      active = false;
    };
  }, [needJobs]);
  const data = useMemo(() => raw && indexWorkspace(raw, jobData), [raw, jobData]);
  const selectedCompany = data?.byId.get(q.get("company"));
  const watching = selectedCompany?.runs.some((r) => ["ready", "working"].includes(r.status));
  useEffect(() => {
    if (!watching || busy) return;
    let active = true;
    async function poll() {
      await refresh();
      if (active) timer = setTimeout(poll, 5000);
    }
    let timer = setTimeout(poll, 5000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [watching, busy, refresh]);
  function route(next, replace = false) {
    if (next.toString() === location.search.slice(1)) return;
    history[replace ? "replaceState" : "pushState"](
      null,
      "",
      location.pathname + (next.size ? "?" + next : ""),
    );
    setRoute(parseRoute());
  }
  function update(patch, replace) {
    route(changeURL(new URLSearchParams(location.search), patch), replace);
  }
  function go(view, patch) {
    views.current[section] = changeURL(q, {
      company: null,
      tab: null,
      person: null,
      rejection: null,
      run: null,
      name: null,
      domain: null,
    });
    route(changeURL(patch ? null : views.current[view], { view, ...patch }));
  }
  const entryName = q.get("name"),
    entryDomain = q.get("domain");
  useEffect(() => {
    if (!entryName) return;
    let active = true;
    api("/companies?" + new URLSearchParams({ name: entryName, domain: entryDomain || "" }))
      .then(({ companies }) => {
        if (!active) return;
        const single = companies.length === 1 ? companies[0] : null;
        update(
          { view: "companies", company: single?.id, q: single ? null : entryName, name: null, domain: null },
          true,
        );
      })
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [entryName, entryDomain]);
  async function execute(c, mode, form, existing) {
    if (lock.current || !c) return;
    lock.current = true;
    setBusy(true);
    const notice = (message, id, failed = false, run = null) => {
      if (alive.current) setProgress({ company: c.name, companyId: c.id, message, id, failed, run });
    };
    notice("Starting discovery…", existing?.id);
    try {
      let r =
        existing || (await api("/runs", "POST", { ...form, company: c.id, mode, id: crypto.randomUUID() }));
      if (!existing && alive.current) await refresh();
      while (alive.current && ["ready", "working"].includes(r.status)) {
        notice(phases[r.phase]?.title || r.phase, r.id, false, r);
        if (r.status === "working") await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!alive.current) break;
        const previous = r.version;
        r = await api("/runs/" + r.id + "/step", "POST", { version: r.version });
        if (r.version !== previous && r.status === "ready") void refresh();
      }
      notice(
        r.error || (r.reviewCandidate ? "Candidate review complete" : "Complete · " + r.found + " people"),
        r.id,
        !!r.error,
      );
    } catch (e) {
      notice(e.message, existing?.id, true);
    } finally {
      if (alive.current) {
        await refresh();
        setBusy(false);
      }
      lock.current = false;
    }
  }
  const nav = (view) => {
    const Icon = icons[view];
    return (
      <a
        key={view}
        href={"?view=" + view}
        aria-label={sections[view]}
        title={sections[view]}
        aria-current={section === view ? "page" : undefined}
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            go(view);
          }
        }}
      >
        <Icon />
        <span>{sections[view]}</span>
      </a>
    );
  };
  return (
    <div className="iw-shell" data-collapsed={collapsed}>
      <aside className="iw-rail">
        <div className="iw-brand">
          <span className="iw-mark">
            <Compass />
          </span>
          <strong>
            Company
            <br />
            Intelligence
          </strong>
        </div>
        <nav aria-label="Intelligence workspace">{Object.keys(sections).map(nav)}</nav>
        <div className="iw-railfoot">
          <a href="index.html" title="Back to Find Jobs" aria-label="Back to Find Jobs">
            <ArrowLeft />
            <span>Find Jobs</span>
          </a>
          <button
            className="iw-collapse"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => {
              localStorage.setItem("intelligence-rail", collapsed ? "open" : "closed");
              collapse(!collapsed);
            }}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            <span>Collapse sidebar</span>
          </button>
        </div>
      </aside>
      <div className="iw-main">
        <header className="iw-top">
          <span>
            <LockKeyhole size={14} />
            {local ? "Local workspace" : "Private workspace"}
            <ChevronRight size={13} />
            <b>{sections[section]}</b>
          </span>
          <div>
            <ThemeToggle />
            <AccountSlot />
          </div>
        </header>
        <div className="iw-page" key={section}>
          <header className="iw-heading">
            <h1 id="content" tabIndex="-1">
              {sections[section]}
            </h1>
          </header>
          {progress && (!selectedCompany || selectedCompany.id !== progress.companyId || q.has("run")) && (
            <div className="iw-notice" role={progress.failed ? "alert" : "status"}>
              <Activity size={15} />
              <span>
                {progress.company} · {progress.message}
              </span>
              {!busy && progress.id && (
                <button className="iw-link" onClick={() => go("runs", { run: progress.id })}>
                  View run
                </button>
              )}
            </div>
          )}
          {error && (
            <div className="iw-notice" role="alert">
              {error}
              <button className="iw-link" onClick={refresh}>
                Retry
              </button>
            </div>
          )}
          {!data && !error && <p role="status">Loading workspace…</p>}
          {data && (
            <>
              {section === "overview" && <Overview data={data} go={go} />}
              {section === "companies" && (
                <>
                  {jobsMessage && (
                    <p className="iw-muted" role="status">
                      {jobsMessage}
                    </p>
                  )}
                  <Companies data={data} q={q} update={update} />
                </>
              )}
              {section === "people" && (
                <PeopleDirectory
                  data={data}
                  q={q}
                  update={update}
                  execute={execute}
                  refresh={refresh}
                  busy={busy}
                />
              )}
              {section === "runs" && <Runs data={data} q={q} update={update} />}
              {section === "usage" && <Usage data={data} q={q} update={update} go={go} />}
              {section === "settings" && (
                <Spending
                  data={{ budgets: data.budgets, usage: monthly(data.activity, monthUTC()) }}
                  busy={busy}
                  onSave={async (v) => {
                    await api("/settings", "PUT", v);
                    await refresh();
                  }}
                />
              )}
              <Details
                data={data}
                q={q}
                update={update}
                busy={busy}
                execute={execute}
                progress={progress}
                jobsMessage={jobsMessage}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
function Intelligence() {
  const { ready, account, localDiscovery } = useAuth();
  if (account?.isAdmin || localDiscovery)
    return <Workspace key={account?.id || "local"} local={localDiscovery} />;
  return (
    <>
      <SiteHeader counter={false} />
      <div className="p-6" role="status">
        {!ready
          ? "Checking access…"
          : account
            ? "Administrator access is required."
            : "Sign in with your administrator Google account to open company intelligence."}
      </div>
    </>
  );
}
mount(Intelligence);
