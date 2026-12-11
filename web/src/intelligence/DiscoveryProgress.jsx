import { Check, ChevronRight } from "lucide-react";
import { TextAction } from "./Table.jsx";

export const phases = {
  plan: {
    label: "Plan",
    title: "Planning queries",
    detail: "OpenAI chooses search terms for the roles and location you selected.",
  },
  search: {
    label: "Search",
    title: "Finding sources",
    detail: "The search checks the cache first, then uses Exa if fresh results are needed.",
  },
  extract: {
    label: "Enrich profiles",
    title: "Enriching profiles from sources",
    detail: "OpenAI reads the sources for names, roles, profile links and publicly listed work emails.",
  },
  score: {
    label: "Score",
    title: "Checking relevance",
    detail: "Jev classifies role, seniority and fit. Matching profiles are then saved to People.",
  },
};
const runName = (r) =>
  r.reviewCandidate
    ? "Candidate review"
    : r.mode === "comparison"
      ? "Search comparison"
      : r.mode === "replay"
        ? "Evidence replay"
        : "Discovery";

export function DiscoveryProgress({ run, driving, openRun, resume, busy }) {
  const name = runName(run);
  const phase = phases[run.phase];
  const active = ["ready", "working"].includes(run.status);
  const next = active && !driving && run.status === "ready";
  const order =
    run.mode === "replay" ? (run.scoringOnly ? ["score"] : ["extract", "score"]) : Object.keys(phases);
  const result = run.reviewCandidate
    ? "Open the run to inspect the assessment."
    : run.mode === "comparison"
      ? "Open the run to compare standard and deep search results."
      : run.saved == null
        ? "See the run for the recorded results."
        : run.saved === 0
          ? "This run saved no matching profiles."
          : run.saved + (run.saved === 1 ? " profile saved" : " profiles saved") + " to People.";
  const detail =
    run.phase === "score" && (run.reviewCandidate || run.mode === "comparison")
      ? "Jev assesses the candidates against the selected criteria."
      : phase?.detail;
  return (
    <section className="iw-runprogress" aria-label={name + " progress"}>
      <div aria-live="polite">
        {active && (
          <small>
            {name}
            {next ? " · Ready to continue" : " · In progress"}
          </small>
        )}
        <h3>
          {active
            ? (next ? "Next step · " : "") + (phase?.title || "Preparing run")
            : run.status === "stopped"
              ? name + " stopped"
              : name + " complete"}
        </h3>
        <p>
          {active
            ? detail
            : run.status === "stopped"
              ? run.error || "The run ended before completion."
              : result}
        </p>
      </div>
      {active && (
        <ol aria-label="Stages for this batch">
          {order.map((key, i) => (
            <li
              key={key}
              aria-current={key === run.phase ? "step" : undefined}
              data-past={i < order.indexOf(run.phase)}
            >
              {i < order.indexOf(run.phase) && <Check size={13} aria-label="Completed" />}
              {phases[key].label}
              {i < order.length - 1 && <ChevronRight aria-hidden="true" size={12} />}
            </li>
          ))}
        </ol>
      )}
      <div className="iw-runlinks">
        {next && !busy && <TextAction onClick={resume}>Continue run</TextAction>}
        <TextAction onClick={openRun}>View run details</TextAction>
      </div>
    </section>
  );
}
