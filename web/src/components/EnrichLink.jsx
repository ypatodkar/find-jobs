export default function EnrichLink({ company, domain }) {
  const query = new URLSearchParams({ name: company });
  if (domain) query.set("domain", domain);
  return (
    <a
      className="inline-flex shrink-0 items-center rounded px-1 text-xs font-medium underline decoration-border underline-offset-4 hover:decoration-current focus-visible:ring-2"
      href={"intelligence.html?" + query}
      onClick={(event) => event.stopPropagation()}
    >
      Enrich People
    </a>
  );
}
