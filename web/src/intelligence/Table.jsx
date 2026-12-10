import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";

export function Pill({ children, tone }) {
  return (
    <span className="iw-pill" data-tone={tone}>
      {children}
    </span>
  );
}
export function TextAction({ children, onClick }) {
  return (
    <button className="iw-link" onClick={onClick}>
      {children}
    </button>
  );
}
export function Filter({ label, values, options, onChange }) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1 font-semibold">{label}</legend>
      <div className="max-h-36 overflow-y-auto space-y-1">
        {options.map((o) => {
          const [id, name] = Array.isArray(o) ? o : [o, o];
          return (
            <label key={id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={values.includes(id)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...values, id] : values.filter((x) => x !== id))
                }
              />
              {name}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
export function Table({
  rows,
  columns,
  q,
  update,
  filters = [],
  matches = () => true,
  label,
  defaultSort,
  searchText,
  children,
  empty = "No records match these filters.",
}) {
  const term = (q.get("q") || "").toLowerCase().trim(),
    sort = q.get("sort") || defaultSort || columns[0].key,
    desc = sort.startsWith("-");
  const col = columns.find((c) => c.key === sort.replace(/^-/, "")) || columns[0];
  const value = (c, r) => (c.value ? c.value(r) : r[c.key]);
  const filtered = rows.filter((r) => (!term || searchText(r).toLowerCase().includes(term)) && matches(r));
  filtered.sort((a, b) => {
    const x = value(col, a),
      y = value(col, b);
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    const n =
      typeof x === "number" && typeof y === "number"
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true });
    return desc ? -n : n;
  });
  const pages = Math.max(1, Math.ceil(filtered.length / 25)),
    page = Math.max(1, Math.min(pages, Math.trunc(Number(q.get("page"))) || 1)),
    offset = (page - 1) * 25;
  const active = filters.reduce((n, f) => n + q.getAll(f.key).length, 0);
  return (
    <section aria-label={label} className="iw-tablebox">
      <div className="iw-tools">
        <label className="iw-search">
          <Search size={15} />
          <Input
            type="search"
            aria-label={"Search " + label}
            placeholder={"Search " + label.toLowerCase() + "…"}
            value={q.get("q") || ""}
            onChange={(e) => update({ q: e.target.value, page: null }, true)}
          />
        </label>
        {filters.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm">
                <SlidersHorizontal />
                Filters{active ? " · " + active : ""}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-[65dvh] w-72 overflow-y-auto space-y-4 text-sm">
              {filters.map((f) => (
                <Filter
                  key={f.key}
                  label={f.label}
                  values={q.getAll(f.key)}
                  options={f.options}
                  onChange={(values) => update({ [f.key]: values, page: null }, true)}
                />
              ))}
            </PopoverContent>
          </Popover>
        )}
        {children}
        {active > 0 && (
          <button
            className="iw-link"
            onClick={() =>
              update(Object.fromEntries(filters.map((f) => [f.key, null]).concat([["page", null]])))
            }
          >
            Clear filters
          </button>
        )}
      </div>
      <div className="iw-scroll" role="region" aria-label={label + " table"} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={col.key === c.key ? (desc ? "descending" : "ascending") : undefined}
                >
                  {c.noSort ? (
                    c.label
                  ) : (
                    <button
                      onClick={() =>
                        update({ sort: (col.key === c.key && !desc ? "-" : "") + c.key, page: null })
                      }
                    >
                      {c.label}
                      {col.key === c.key ? desc ? <ArrowDown /> : <ArrowUp /> : <ChevronsUpDown />}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(offset, offset + 25).map((r) => (
              <tr key={r.id}>
                {columns.map((c) => (
                  <td key={c.key}>
                    {(c.render ? c.render(r) : value(c, r)) ?? <span className="iw-dash">—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!filtered.length && <p className="iw-empty">{empty}</p>}
      <footer className="iw-pager">
        <span>
          {filtered.length ? offset + 1 : 0}–{Math.min(offset + 25, filtered.length)} of{" "}
          {filtered.length.toLocaleString()}
        </span>
        <div>
          <Button
            aria-label="Previous page"
            size="icon-sm"
            variant="ghost"
            disabled={page <= 1}
            onClick={() => update({ page: page - 1 })}
          >
            <ChevronLeft />
          </Button>
          <span>
            {page} / {pages}
          </span>
          <Button
            aria-label="Next page"
            size="icon-sm"
            variant="ghost"
            disabled={page >= pages}
            onClick={() => update({ page: page + 1 })}
          >
            <ChevronRight />
          </Button>
        </div>
      </footer>
    </section>
  );
}
