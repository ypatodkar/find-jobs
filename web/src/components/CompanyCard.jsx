// One company in the Companies tab, as a card: its logo (or its initials), name, facts,
// role count and where it is hiring. The whole header is one button that opens the
// card to list its roles as rows (JobRow, inGroup).
//
// Opening is owned by JobsWorkspace (`open`, `onToggle`), not by the card: the first
// company opens by itself beside the list, and a role restored from history opens its
// company. So this is a plain disclosure button with aria-expanded rather than a
// Collapsible, whose open content would also count as an open overlay to the ↑ / ↓
// handler.
import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon, EyeIcon, MapPinIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { compactPay, relativeDate } from "../lib/jobs.js";
import { monogram, openedLabel } from "../lib/groups.js";
import EnrichLink from "./EnrichLink.jsx";
import JobRow, { AcquiredNote } from "./JobRow.jsx";

const SIZE_LABELS = { "1-10": "1–10", "11-50": "11–50", "51-200": "51–200", "201-1000": "201–1,000", "1000+": "1,000+" };

// Items separated by dots, each wrapping as a whole (a city with its count, a fact).
// The dot stays at the end of the item before it and the only break points are just
// after the dots, so a wrapped line starts flush with the one above.
function DotList({ items }) {
  return items.map(({ key, className, node }, i) => (
    <Fragment key={key}>
      {i ? <>&#8203;</> : null}
      <span className={cn("whitespace-nowrap", className)}>
        {node}{i < items.length - 1 ? <span className="cg-sep mx-1.5" aria-hidden="true">·</span> : null}
      </span>
    </Fragment>
  ));
}

export default function CompanyCard({ isAdmin, group: g, open, onToggle, selectedId, onSelect, opened, seen }) {
  const m = monogram(g.company);
  const [logoFailed, setLogoFailed] = useState(false);
  const n = g.jobs.length;
  const id = useId();
  // Roles without a city (a saved role no longer listed) add nothing to "Hiring in".
  const cities = [...g.cities.entries()].filter(([c]) => c).sort((a, b) => b[1] - a[1]);
  const facts = [
    g.size ? (SIZE_LABELS[g.size] || g.size) + " staff" : null,
    g.stage,
    g.payMax ? "up to $" + Math.round(g.payMax / 1000) + "k" : null,
    g.newest ? relativeDate(new Date(g.newest).toISOString()) : null,
  ].filter(Boolean);

  const headerRef = useRef(null);
  const pinnedTop = useRef(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!open) {
      if (pinnedTop.current !== null) {
        // Keep the collapsed company in view when a long list disappears above us.
        window.scrollBy({ top: header.getBoundingClientRect().top - pinnedTop.current, behavior: "instant" });
        pinnedTop.current = null;
      }
      return;
    }
    const card = header.parentElement;
    const measure = () => card.style.setProperty("--company-header-height", header.offsetHeight + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [open]);

  const toggle = () => {
    const header = headerRef.current;
    const top = header.getBoundingClientRect().top;
    if (open && top > header.parentElement.getBoundingClientRect().top + 2) pinnedTop.current = top;
    onToggle(g.company);
  };

  const factList = facts.length || opened ? (
    <span className="cg-facts">
      <DotList items={[
        ...facts.map((f) => ({ key: f, className: "cg-fact", node: f })),
        ...(opened ? [{
          key: "opened", className: "job-company-opened",
          node: <><EyeIcon aria-hidden="true" className="mr-1 inline size-3.5 align-[-0.15em]" />{openedLabel(opened)}</>,
        }] : []),
      ]} />
    </span>
  ) : null;
  const cityList = cities.length ? (
    <span className="cg-cities">
      <span className="cg-label sr-only">Hiring in </span>
      <DotList items={cities.map(([c, k], i) => ({
        key: c, className: "cg-city",
        node: <>{i === 0 && <MapPinIcon aria-hidden="true" className="mr-1 inline size-3.5 align-[-0.15em]" />}{c}{k < n ? <>&nbsp;<span className="cg-n tabular">({k})</span></> : null}</>,
      }))} />
    </span>
  ) : null;

  return (
    <section className={cn("cgroup overflow-clip rounded-xl border bg-card text-card-foreground", open && "is-open")}>
      <div ref={headerRef} className={cn("flex items-center bg-card", isAdmin && "pr-3",
        open && "sticky top-[calc(var(--header-height)+var(--toolbar-height,0px))] z-10")}>
        <button
          aria-labelledby={id + "-name " + id + "-count"}
          aria-describedby={factList || cityList ? id + "-summary" : undefined}
          className="cg-head group/head grid min-w-0 flex-1 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 bg-card px-4 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset"
          type="button" data-company={g.company} aria-expanded={open} onClick={toggle}
        >
          {/* Contained, not cropped: logos are wordmarks and squares alike. Grey until
              looked at, so a column of brand colours does not shout over the list. */}
          {g.logo && !logoFailed ? (
            <span className="cg-logo col-start-1 row-start-1 row-span-2 grid size-9 self-start place-items-center overflow-hidden rounded-md border bg-background p-1">
              <img src={g.logo} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setLogoFailed(true)}
                className={cn("size-full object-contain opacity-80 grayscale transition motion-reduce:transition-none group-hover/head:opacity-100 group-hover/head:grayscale-0", open && "opacity-100 grayscale-0")} />
            </span>
          ) : (
            <span className="cg-mono col-start-1 row-start-1 row-span-2 grid size-9 self-start place-items-center rounded-md bg-muted text-xs font-semibold tracking-wide text-muted-foreground" aria-hidden="true">{m.initials}</span>
          )}
          <span id={id + "-name"} className="cg-name col-start-2 row-start-1 min-w-0 text-[15px] leading-5 font-medium [overflow-wrap:anywhere]">{g.company}<AcquiredNote company={g.company} /></span>
          <Badge id={id + "-count"} variant="secondary" className="cg-count tabular col-start-3 row-start-1">{n} role{n === 1 ? "" : "s"}</Badge>
          <ChevronDownIcon aria-hidden="true"
            className="cg-toggle col-start-4 row-start-1 size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded/head:rotate-180 motion-reduce:transition-none" />
          {(factList || cityList) && (
            <span id={id + "-summary"} className="cg-summary col-start-2 -col-end-1 row-start-2 text-sm leading-5 text-muted-foreground">
              {factList}{factList && cityList && " "}{cityList}
            </span>
          )}
        </button>
        {isAdmin && <EnrichLink company={g.company} domain={g.jobs[0]?.domain} />}
      </div>
      {open ? (
        // data-pay: whether any role here shows pay, so the rows can drop an empty pay column.
        <div className="cg-body @container [&_.job]:scroll-mt-(--company-header-height) [&_.job-title]:scroll-mt-(--company-header-height) flex flex-col gap-0.5 border-t py-2" data-pay={g.jobs.some((j) => compactPay(j)) ? "yes" : "no"}>
          {g.jobs.map((j) => <JobRow key={j.job_id} job={j} inGroup selected={j.job_id === selectedId} onSelect={onSelect} seen={!!seen[j.job_id]} />)}
        </div>
      ) : null}
    </section>
  );
}
