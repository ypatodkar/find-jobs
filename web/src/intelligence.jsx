import { useEffect, useRef, useState } from "react";
import { mount } from "./boot.jsx";
import { call, json, useAuth } from "./lib/auth.js";
import SiteHeader from "./components/SiteHeader.jsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { card, heading, label, money, People, RunLog } from "./components/DiscoveryResults.jsx";

const api = (path, method, body) =>
  call("/admin/intelligence" + path, method ? json(method, body) : undefined);
const query = new URLSearchParams(location.search);
const initial = { roles: [], custom: "", location: "", searches: 3, people: 20, fresh: false };
const budgetLabels = {
  exa: "Exa / month",
  openai: "OpenAI / month",
  jev: "Jev / month",
  run: "Combined / discovery run",
};

function Spending({ data, onSave, busy }) {
  const [values, setValues] = useState(data.budgets);
  const [message, setMessage] = useState("");
  async function save(event) {
    event.preventDefault();
    setMessage("");
    try {
      await onSave(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)])));
      setMessage("Limits saved.");
    } catch (e) {
      setMessage(e.message);
    }
  }
  return (
    <details className={card}>
      <summary className="cursor-pointer font-semibold">Spending limits</summary>
      <form onSubmit={save} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(budgetLabels).map(([k, title]) => (
            <label key={k} className={label}>
              {title} (USD)
              <Input
                required
                type="number"
                min="0"
                max="10000"
                step="0.000001"
                value={values[k]}
                onChange={(e) => setValues({ ...values, [k]: e.target.value })}
              />
              {k !== "run" && (
                <span className="text-xs font-normal text-muted-foreground">
                  {money(data.usage.find((u) => u.provider === k)?.cost || 0)} used this month (UTC)
                </span>
              )}
            </label>
          ))}
        </div>
        <Button size="sm" variant="outline" disabled={busy}>
          Save limits
        </Button>{" "}
        <span role="status">{message}</span>
      </form>
    </details>
  );
}
function Company({ id }) {
  const [data, setData] = useState(null),
    [form, setForm] = useState(initial),
    [error, setError] = useState(""),
    [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false),
    locked = useRef(false),
    alive = useRef(false);
  const load = () => api("/dashboard?company=" + encodeURIComponent(id));
  async function refresh() {
    const next = await load();
    if (alive.current) setData(next);
  }
  useEffect(() => {
    let active = true;
    alive.current = true;
    load()
      .then((d) => active && setData(d))
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
      alive.current = false;
    };
  }, [id]);
  function change(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
  }
  async function execute(mode, existing) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setProgress("Starting…");
    try {
      let run =
        existing ||
        (await api("/runs", "POST", {
          ...form,
          company: id,
          mode,
          id: crypto.randomUUID(),
          people: Number(form.people),
          searches: Number(form.searches),
          custom: form.custom
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        }));
      while (alive.current && ["ready", "working"].includes(run.status)) {
        setProgress(
          {
            plan: "Planning the search",
            extract: "Reading the evidence",
            search: "Searching " + data.company.name,
            score: "Classifying people",
          }[run.phase] + "…",
        );
        if (run.status === "working") await new Promise((r) => setTimeout(r, 1500));
        if (!alive.current) break;
        run = await api("/runs/" + run.id + "/step", "POST", { version: run.version });
      }
      setProgress(
        run.error ||
          (run.mode === "comparison"
            ? "Comparison finished."
            : "Discovery finished. " + run.found + " people in this run."),
      );
    } catch (e) {
      setError(e.message);
      setProgress("");
    } finally {
      try {
        if (alive.current) await refresh();
      } catch (e) {
        setError(e.message);
      }
      locked.current = false;
      setBusy(false);
    }
  }
  if (!data) return <p role="status">{error || "Loading company…"}</p>;
  return (
    <>
      <header className="space-y-1">
        <p className="text-sm text-muted-foreground">Company intelligence</p>
        <h1 id="content" className="text-3xl font-semibold tracking-tight">
          {data.company.name}
        </h1>
        <p className="text-sm text-muted-foreground">{data.company.domain}</p>
      </header>
      <People
        people={data.people}
        latest={data.runs.find((r) => r.status === "complete" && r.mode !== "comparison")}
      />
      <form
        className={card}
        onSubmit={(e) => {
          e.preventDefault();
          execute(e.nativeEvent.submitter?.value === "comparison" ? "comparison" : "discovery");
        }}
      >
        <h2 className={heading}>Discover people</h2>
        <fieldset disabled={busy} className="space-y-4">
          <legend className="mb-2 text-sm font-medium">Roles</legend>
          <div className="flex flex-wrap gap-2">
            {data.roles.map((r) => (
              <label
                key={r}
                className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm has-checked:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={form.roles.includes(r)}
                  onChange={(e) =>
                    change("roles", e.target.checked ? [...form.roles, r] : form.roles.filter((x) => x !== r))
                  }
                />
                {r}
              </label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={label}>
              Custom titles
              <Input
                value={form.custom}
                placeholder="Separate titles with commas"
                onChange={(e) => change("custom", e.target.value)}
              />
            </label>
            <label className={label}>
              Location
              <Input
                value={form.location}
                maxLength={160}
                placeholder="Any location"
                onChange={(e) => change("location", e.target.value)}
              />
            </label>
            <label className={label}>
              Maximum searches
              <Input
                type="number"
                required
                min="1"
                max="12"
                value={form.searches}
                onChange={(e) => change("searches", e.target.value)}
              />
            </label>
            <label className={label}>
              Maximum people
              <Input
                type="number"
                required
                min="1"
                max="100"
                value={form.people}
                onChange={(e) => change("people", e.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.fresh} onChange={(e) => change("fresh", e.target.checked)} />
            Run fresh searches, bypassing the 30-day cache
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <Button value="discovery" type="submit" disabled={!form.roles.length && !form.custom.trim()}>
              Enrich People
            </Button>
            <span className="text-sm text-muted-foreground">
              {money(Math.round(data.budgets.run * 1e6))} run limit
            </span>
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Compare search modes</summary>
            <p className="my-2 text-sm text-muted-foreground">
              Run one fresh standard search and one fresh Deep Search with the same query. Results stay in run
              history. The comparison has a separate $1 cap and uses the monthly provider budgets.
            </p>
            <Button
              type="submit"
              value="comparison"
              variant="outline"
              size="sm"
              disabled={Number(form.searches) < 2 || (!form.roles.length && !form.custom.trim())}
            >
              Run comparison
            </Button>
          </details>
        </fieldset>
        {progress && <p role="status">{progress}</p>}
        {error && <p role="alert">{error}</p>}
      </form>
      <Spending
        data={data}
        busy={busy}
        onSave={async (v) => {
          await api("/settings", "PUT", v);
          await refresh();
        }}
      />
      <section className={card}>
        <h2 className={heading}>Run history</h2>
        {!data.runs.length && <p className="text-sm text-muted-foreground">No discovery runs yet.</p>}
        {data.runs.map((r) => (
          <RunLog
            key={r.id + "-" + r.version + "-" + r.status}
            run={r}
            busy={busy}
            resume={(run) => execute(run.mode, run)}
            load={(id) => api("/runs/" + id + "/history")}
            loadTrace={(id, step) => api("/runs/" + id + "/calls/" + step)}
          />
        ))}
      </section>
    </>
  );
}
function Directory() {
  const [matches, setMatches] = useState(null),
    [error, setError] = useState("");
  const [id, setId] = useState(query.get("company"));
  useEffect(() => {
    if (id) return;
    let active = true;
    api(
      "/companies?" +
        new URLSearchParams({ name: query.get("name") || "", domain: query.get("domain") || "" }),
    )
      .then(({ companies }) => {
        if (!active) return;
        if (companies.length === 1) setId(companies[0].id);
        else setMatches(companies);
      })
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [id]);
  if (id) return <Company key={id} id={id} />;
  return (
    <section className={card}>
      <h1 className={heading}>Company intelligence</h1>
      {error ||
        (matches === null
          ? "Loading company…"
          : matches.length
            ? "Choose a company from the registry."
            : "No matching company in the registry.")}
      {matches?.map((c) => (
        <div key={c.id}>
          <Button variant="outline" onClick={() => setId(c.id)}>
            {c.name} · {c.domain || c.id}
          </Button>
        </div>
      ))}
      <p>
        <a className="text-sm underline" href="index.html">
          Back to jobs
        </a>
      </p>
    </section>
  );
}
function Intelligence() {
  const { account, ready, localDiscovery } = useAuth();
  return (
    <>
      <SiteHeader counter={false} />
      <div className="mx-auto grid w-full max-w-5xl gap-5 px-4 py-6 md:px-6 md:py-10">
        {localDiscovery && (
          <p className="text-sm text-muted-foreground">
            Local testing · Discovery uses your configured provider keys.
          </p>
        )}
        {account?.isAdmin || localDiscovery ? (
          <Directory key={account?.id || "local"} />
        ) : (
          <p role="status">
            {!ready
              ? "Checking access…"
              : account
                ? "Administrator access is required."
                : "Sign in with your administrator Google account to open company intelligence."}
          </p>
        )}
      </div>
    </>
  );
}
mount(Intelligence);
