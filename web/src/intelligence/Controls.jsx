import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { label, money } from "../components/DiscoveryResults.jsx";
const initial = { roles: [], custom: "", location: "", searches: 3, people: 20, fresh: false };
const budgetLabels = {
  exa: "Exa / month",
  openai: "OpenAI / month",
  jev: "Jev / month",
  run: "Combined / discovery run",
};

export function Spending({ data, onSave, busy }) {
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
    <section className="iw-box max-w-3xl">
      <h2>Spending limits</h2>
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
    </section>
  );
}
export function DiscoveryForm({ data, busy, onStart }) {
  const [form, setForm] = useState(initial);
  const change = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(e.nativeEvent.submitter?.value === "comparison" ? "comparison" : "discovery", {
          ...form,
          people: Number(form.people),
          searches: Number(form.searches),
          custom: form.custom
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        });
      }}
    >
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
            Start discovery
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
    </form>
  );
}
