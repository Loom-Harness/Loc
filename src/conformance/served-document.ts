// Whether the OpenAPI document a server serves describes what the reference
// document declares: every success answer, member by member.
//
// A foreign server owes the reference its answers, not a document of its own, so
// the gate names a gap and does not fail on it.  A generated server's document is
// the compiler's, and there a gap is a bug: the behavioural tier and the corpus
// run of the gate fail on one.

type Json = Record<string, unknown>;

interface Doc {
  readonly paths?: Record<string, Record<string, unknown>>;
  readonly components?: { readonly schemas?: Record<string, unknown> };
}

interface Docs {
  readonly served: Doc;
  readonly reference: Doc;
}

const SUCCESS = /^2\d\d$/;

/** `schema` with its reference followed. */
function resolve(schema: unknown, doc: Doc): Json {
  let s = schema as Json | undefined;
  for (let i = 0; typeof s?.$ref === "string" && i < 20; i++) {
    s = doc.components?.schemas?.[s.$ref.replace("#/components/schemas/", "")] as Json | undefined;
  }
  return s ?? {};
}

/** The non-null shape of a schema: OpenAPI 3.1 spells absence as a type array
 *  or a union with null, and the two documents may pick either. */
function present(schema: unknown, doc: Doc): { readonly s: Json; readonly arms?: unknown[] } {
  const s = resolve(schema, doc);
  const arms = (s.anyOf ?? s.oneOf) as unknown[] | undefined;
  if (arms) {
    const some = arms.filter((a) => resolve(a, doc).type !== "null");
    return some.length === 1 ? present(some[0], doc) : { s, arms: some };
  }
  if (!Array.isArray(s.type)) return { s };
  const types = s.type.filter((t) => t !== "null");
  return { s: { ...s, type: types.length === 1 ? types[0] : types } };
}

function diffSchema(
  served: unknown,
  reference: unknown,
  docs: Docs,
  at: string,
  seen: ReadonlySet<unknown>,
  out: string[],
): void {
  const { s, arms: servedArms } = present(served, docs.served);
  const { s: r, arms } = present(reference, docs.reference);
  if (arms && !servedArms && s.type === undefined) {
    out.push(`${at}: no type served, union declared`);
    return;
  }
  if (arms || servedArms) {
    if ((arms?.length ?? 1) !== (servedArms?.length ?? 1)) {
      out.push(
        `${at}: ${servedArms?.length ?? 1} union arm(s) served, ${arms?.length ?? 1} declared`,
      );
      return;
    }
    arms?.forEach((arm, i) => {
      diffSchema(servedArms?.[i], arm, docs, `${at}|${i}`, seen, out);
    });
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
  const declared = resolve(reference, docs.reference);
  if (!r.properties || seen.has(declared)) return;
  const members = (s.properties ?? {}) as Json;
  for (const [name, member] of Object.entries(r.properties as Json)) {
    if (!members[name]) out.push(`${at}.${name}: declared, not served`);
    else
      diffSchema(members[name], member, docs, `${at}.${name}`, new Set([...seen, declared]), out);
  }
}

const bodyOf = (response: unknown): unknown =>
  ((response as Json | undefined)?.content as Record<string, Json> | undefined)?.[
    "application/json"
  ]?.schema;

/** One line per place the served document's success answers fall short of the
 *  reference's. */
export function servedDocumentGaps(served: Doc, reference: Doc): string[] {
  const out: string[] = [];
  const docs = { served, reference };
  for (const [path, methods] of Object.entries(reference.paths ?? {})) {
    for (const [method, op] of Object.entries(methods)) {
      const responses = ((op as Json).responses ?? {}) as Json;
      for (const [status, response] of Object.entries(responses)) {
        const declared = bodyOf(response);
        if (!SUCCESS.test(status) || !declared) continue;
        const at = `${method.toUpperCase()} ${path} ${status}`;
        const own = served.paths?.[path]?.[method] as Json | undefined;
        const body = bodyOf((own?.responses as Json | undefined)?.[status]);
        if (!body) out.push(`${at}: no body schema served`);
        else diffSchema(body, declared, docs, at, new Set(), out);
      }
    }
  }
  return out;
}
