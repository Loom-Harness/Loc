// A model with one more context, which no deployable hosts and which declares the
// model's own events, aggregates, folds, workflows, enums and value objects again, each in another
// shape.  Only names clash, so the code of the hosted app may not change.

const blank = (s: string): string =>
  s.replace(/\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/g, (m) => " ".repeat(m.length));

/** `source` with that context as its first or its last subdomain. */
export function withNamesakeContext(source: string, at: "first" | "last"): string {
  const text = blank(source);
  const subdomains = [...text.matchAll(/^ *subdomain \w+ *\{/gm)];
  // The aggregates a `using` clause names are declared once in a system.
  const bound = [...text.matchAll(/(?:tenancy|membership|partnership) using (?:\w+\.)?(\w+)/g)];
  const declared = new Set(bound.map((m) => m[1]!));
  const members: string[] = [];
  const again = (pattern: RegExp, write: (name: string) => string): void => {
    for (const [, name] of text.matchAll(pattern)) {
      if (declared.has(name!)) continue;
      declared.add(name!);
      members.push(write(name!));
    }
  };
  again(/\bevent\s+([A-Z]\w*)[^{\n]*\{/g, (n) => `published event ${n} { zz: string }`);
  again(
    /\baggregate\s+([A-Z]\w*)/g,
    (n) => `aggregate ${n} is optimisticallyConcurrent { zz: string }`,
  );
  again(/\benum\s+([A-Z]\w*)/g, (n) => `published enum ${n} { zq, zw }`);
  // A fold or a workflow of the context, over an event of its own.
  members.push(
    "aggregate ZaaRow is optimisticallyConcurrent { zz: string }",
    "event ZaaMoved { row: ZaaRow id, zz: string }",
  );
  again(
    /\bprojection\s+([A-Z]\w*)[^{]*\bkey:/g,
    (n) =>
      `projection ${n} key: ref { ref: ZaaRow id  zz: string?  on(e: ZaaMoved) by e.row { zz := e.zz } }`,
  );
  again(
    /\bworkflow\s+([A-Z]\w*)/g,
    (n) =>
      `workflow ${n} { ref: ZaaRow id  zz: string?  create(e: ZaaMoved) by e.row { zz := e.zz } }`,
  );
  again(/\bvalueObject\s+([A-Z]\w*)/g, (n) => `published valueObject ${n} { zz: int }`);
  if (subdomains.length === 0 || members.length === 0)
    throw new Error("the model has no subdomain, or declares no name to clash with");
  let cut = subdomains[0]!.index;
  if (at === "last") {
    cut = text.indexOf("{", subdomains.at(-1)!.index);
    for (let depth = 0; ; cut++) {
      if (text[cut] === "{") depth++;
      else if (text[cut] === "}" && --depth === 0) break;
    }
    cut++;
  }
  const context = `subdomain Zsub { context Zaa { ${members.join(" ")} } }`;
  return `${source.slice(0, cut)}\n  ${context}\n${source.slice(cut)}`;
}
