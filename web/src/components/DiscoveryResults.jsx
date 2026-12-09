import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

export const card = "space-y-4 rounded-xl border bg-card p-4 text-card-foreground md:p-5";
export const heading = "text-lg font-semibold tracking-tight";
export const label = "grid min-w-0 gap-1.5 text-sm font-medium";
export const money = (micro) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 5,
  }).format(micro / 1e6);
const local = (value) => new Date(value).toLocaleString();
const fields = {
  location: "Location",
  email: "Public professional email",
  linkedin: "LinkedIn",
  github: "GitHub",
  portfolio: "Portfolio",
  experience: "Experience",
  interests: "Technical interests",
  articles: "Articles",
  projects: "Projects",
};
const links = ["linkedin", "github", "portfolio"];
function Outbound({ href, children }) {
  return (
    <a
      href={href}
      className="break-all underline underline-offset-2"
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}
export function People({ people }) {
  const [filters, setFilters] = useState({ name: "", title: "", seniority: "", location: "" });
  const visible = people.filter((p) =>
    Object.entries(filters).every(([k, v]) => (p[k] || "").toLowerCase().includes(v.trim().toLowerCase())),
  );
  return (
    <section className={card}>
      <h2 className={heading}>
        People <Badge variant="secondary">{people.length}</Badge>
      </h2>
      {people.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries({
            name: "Name",
            title: "Position",
            seniority: "Seniority",
            location: "Location",
          }).map(([k, title]) => (
            <label className={label} key={k}>
              {title}
              <Input
                type="search"
                value={filters[k]}
                onChange={(e) => setFilters({ ...filters, [k]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {!visible.length && (
        <p className="text-sm text-muted-foreground">
          {people.length
            ? "No people match these filters."
            : "No people discovered yet. Choose roles and start discovery to find people at this company."}
        </p>
      )}
      {visible.map((p) => (
        <details key={p.id} className="rounded-lg border px-3 py-2">
          <summary className="cursor-pointer">
            <strong>{p.name}</strong>{" "}
            <span className="text-sm text-muted-foreground">
              {p.title}
              {p.location && " · " + p.location}
            </span>
          </summary>
          <div className="mt-3 space-y-3 text-sm">
            <p>
              {p.verifiedAt
                ? "Employment corroborated · " + local(p.verifiedAt)
                : "Employment awaiting corroboration"}{" "}
              · {p.seniority} · {p.relevance === "yes" ? "Relevant" : "Relevance uncertain"}
              {p.confidence != null && " (" + Math.round(p.confidence * 100) + "%)"}
            </p>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[11rem_1fr]">
              {Object.entries(fields).map(([k, title]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{title}</dt>
                  <dd className="min-w-0 wrap-anywhere">
                    {!p[k] ? (
                      "Unavailable"
                    ) : links.includes(k) ? (
                      <Outbound href={p[k]}>{p[k]}</Outbound>
                    ) : Array.isArray(p[k]) ? (
                      p[k].join(" · ")
                    ) : (
                      p[k]
                    )}
                    {p[k] && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {p.corroboratedFields?.[k]
                          ? "Corroborated · " + local(p.corroboratedFields[k])
                          : "Reported"}
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <h3 className="font-medium">Evidence</h3>
            {p.evidence.map((e, i) => (
              <blockquote key={i} className="space-y-1 border-l-2 pl-3">
                <p>{e.quote}</p>
                <cite className="text-xs not-italic text-muted-foreground">
                  <Outbound href={e.url}>{new URL(e.url).hostname}</Outbound> · Retrieved{" "}
                  {local(e.retrievedAt)}
                </cite>
              </blockquote>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}
export function RunLog({ run, load, resume, busy }) {
  const [calls, setCalls] = useState(null),
    [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  async function toggle() {
    setOpen(!open);
    if (open) return;
    setFailure("");
    setCalls(null);
    try {
      setCalls(await load(run.id));
    } catch (e) {
      setFailure(e.message);
    }
  }
  return (
    <article className="space-y-2 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="cursor-pointer font-medium underline underline-offset-4"
          onClick={toggle}
          aria-expanded={open}
        >
          {run.mode === "comparison" ? "Standard vs Deep" : "Discovery"} · {local(run.started)}
        </button>
        <Badge variant="secondary">{run.status}</Badge>
        {["ready", "working"].includes(run.status) && (
          <button
            disabled={busy}
            className="cursor-pointer underline disabled:opacity-50"
            onClick={() => resume(run)}
          >
            Resume
          </button>
        )}
      </div>
      <p className="text-muted-foreground">
        {run.criteria.roles.join(", ")} · {run.found} people · {money(run.cap)} cap
      </p>
      {run.unresolved?.length > 0 && (
        <p>Identity unclear for {run.unresolved.join(", ")}. Evidence retained in this run.</p>
      )}
      {run.error && <p>{run.error}</p>}
      {Object.entries(run.comparison || {}).map(([arm, v]) => (
        <p key={arm}>
          {arm === "deep" ? "Deep" : "Standard"} · {v.sources} sources · {v.people.length} people ·{" "}
          {v.people.filter((p) => p.relevance === "yes").length} relevant
          {open &&
            calls &&
            " · " +
              money(
                calls
                  .filter((c) => c.arm === arm && c.phase !== "plan")
                  .reduce((total, c) => total + c.cost, 0),
              ) +
              " excluding shared planning"}
        </p>
      ))}
      {open && (
        <div className="space-y-3">
          {failure ||
            (!calls
              ? "Loading calls…"
              : !calls.length
                ? "No provider calls."
                : calls.map((c) => (
                    <div key={c.step} className="rounded-md bg-muted p-3">
                      <strong>
                        {c.provider} · {c.phase} · {c.arm}
                      </strong>
                      <p>
                        {money(c.cost)}
                        {c.estimated ? " estimated" : ""} · {c.cached ? "cached" : "provider call"} ·{" "}
                        {c.finished_at
                          ? ((new Date(c.finished_at) - new Date(c.started_at)) / 1000).toFixed(1) + " s"
                          : "in progress"}
                      </p>
                      {c.query && <p className="mt-2">{c.query}</p>}
                      {c.error && <p>{c.error}</p>}
                      {c.usage && Object.keys(c.usage).length > 0 && (
                        <details>
                          <summary>Provider usage</summary>
                          <pre className="whitespace-pre-wrap break-all">
                            {JSON.stringify(c.usage, null, 2)}
                          </pre>
                        </details>
                      )}
                      {c.retrieval && (
                        <details>
                          <summary>{c.retrieval.sources.length} retrieved sources</summary>
                          {c.retrieval.sources.map((s, i) => (
                            <div key={i} className="mt-2">
                              <Outbound href={s.url}>{s.url}</Outbound>
                              <p className="wrap-anywhere">{s.text}</p>
                            </div>
                          ))}
                          {c.retrieval.structured && (
                            <pre className="whitespace-pre-wrap wrap-anywhere">{c.retrieval.structured}</pre>
                          )}
                        </details>
                      )}
                    </div>
                  )))}
        </div>
      )}
    </article>
  );
}
