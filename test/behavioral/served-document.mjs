// Whether the document a node backend serves answers what its reference
// document (`contracts/<deployable>.openapi.json`) declares: every success
// response's body, member by member.

const SUCCESS = /^2\d\d$/;

/** Gaps filed and not fixed yet.  The fix deletes its entry. */
const KNOWN = [
  // #8483: an unpaged list, an optional answer or a page of plain records is
  // served without a schema.  An event stream's page has one.
  /200\[\]: no type served, \w+ declared$/,
  /^(?!.*\/events ).* 200: no type served, \w+ declared$/,
  // #8484: money, and an `int` on a query-time projection's row, are served
  // without their format.
  /: format none served, decimal declared$/,
  /\/projections\/.*: format none served, int32 declared$/,
];

/** `schema` with its reference followed. */
function resolve(schema, doc) {
  let s = schema;
  for (let i = 0; s?.$ref && i < 20; i++) {
    s = doc.components?.schemas?.[s.$ref.replace("#/components/schemas/", "")];
  }
  return s ?? {};
}

/** The non-null shape of a schema: OpenAPI 3.1 spells absence as a type array
 *  or a union with null, and the two documents may pick either. */
function present(schema, doc) {
  const s = resolve(schema, doc);
  const arms = s.anyOf ?? s.oneOf;
  if (arms) {
    const some = arms.filter((a) => resolve(a, doc).type !== "null");
    return some.length === 1 ? present(some[0], doc) : { ...s, arms: some };
  }
  if (!Array.isArray(s.type)) return s;
  const types = s.type.filter((t) => t !== "null");
  return { ...s, type: types.length === 1 ? types[0] : types };
}

function diffSchema(served, reference, docs, at, seen, out) {
  const s = present(served, docs.served);
  const r = present(reference, docs.reference);
  if (r.arms && !s.arms && s.type === undefined) {
    out.push(`${at}: no type served, union declared`);
    return;
  }
  if (r.arms || s.arms) {
    if ((r.arms?.length ?? 1) !== (s.arms?.length ?? 1)) {
      out.push(`${at}: ${s.arms?.length ?? 1} union arm(s) served, ${r.arms?.length ?? 1} declared`);
      return;
    }
    r.arms.forEach((arm, i) => diffSchema(s.arms[i], arm, docs, `${at}|${i}`, seen, out));
    return;
  }
  if (r.type !== undefined && String(s.type) !== String(r.type)) {
    out.push(`${at}: ${s.type ?? "no type"} served, ${r.type} declared`);
    return;
  }
  if (r.format !== undefined && s.format !== r.format) {
    out.push(`${at}: format ${s.format ?? "none"} served, ${r.format} declared`);
  }
  if (r.items) diffSchema(s.items ?? {}, r.items, docs, `${at}[]`, seen, out);
  if (!r.properties || seen.has(r)) return;
  for (const [name, member] of Object.entries(r.properties)) {
    if (!s.properties?.[name]) out.push(`${at}.${name}: declared, not served`);
    else diffSchema(s.properties[name], member, docs, `${at}.${name}`, new Set([...seen, r]), out);
  }
}

/** One line per place the served document's success responses fall short of the
 *  reference's. */
export function servedDocumentGaps(served, reference) {
  const out = [];
  const docs = { served, reference };
  for (const [path, methods] of Object.entries(reference.paths ?? {})) {
    for (const [method, op] of Object.entries(methods)) {
      for (const [status, response] of Object.entries(op.responses ?? {})) {
        const declared = response.content?.["application/json"]?.schema;
        if (!SUCCESS.test(status) || !declared) continue;
        const at = `${method.toUpperCase()} ${path} ${status}`;
        const answer = served.paths?.[path]?.[method]?.responses?.[status];
        const body = answer?.content?.["application/json"]?.schema;
        if (!body) out.push(`${at}: no body schema served`);
        else diffSchema(body, declared, docs, at, new Set(), out);
      }
    }
  }
  return out.filter((gap) => !KNOWN.some((known) => known.test(gap)));
}
