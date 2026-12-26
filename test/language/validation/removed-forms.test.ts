// Gate for D-DECL-HEADER and D-TIME-AS-EVENT (docs/decisions).
// A spelling the language dropped is refused on the keyword the author wrote,
// with its replacement named (`loom.removed-*`).

import { describe, expect, it } from "vitest";
import type { LspDiagnostic as Diagnostic } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const codes = (d: Diagnostic[]): string[] => d.map((x) => String(x.code ?? "")).filter(Boolean);

const model = (kw: string): string => `
  system S { subdomain M { context C {
    ${kw} Cost { amount: decimal }
    aggregate Order { code: string }
  } } }
`;

describe("removed forms", () => {
  it("`valueobject` is refused with the new spelling named", async () => {
    const { diagnostics } = await parseString(model("valueobject"));
    expect(codes(diagnostics)).toContain("loom.removed-valueobject");
    expect(diagnostics.find((d) => d.code === "loom.removed-valueobject")?.message).toContain(
      "valueObject",
    );
  });

  it("`valueObject` is accepted", async () => {
    const { diagnostics } = await parseString(model("valueObject"));
    expect(codes(diagnostics)).not.toContain("loom.removed-valueobject");
  });

  it("a retrieval's `where:` is refused with the colon-free spelling named", async () => {
    const src = (where: string): string => `
      system S { subdomain M { context C {
        aggregate Order { code: string }
        retrieval ByCode of Order { ${where} code == "a" }
      } } }
    `;
    const old = await parseString(src("where:"));
    expect(codes(old.diagnostics)).toContain("loom.removed-retrieval-where-colon");
    const next = await parseString(src("where"));
    expect(codes(next.diagnostics)).not.toContain("loom.removed-retrieval-where-colon");
  });

  it("a workflow's `eventSourced` is refused with `persistedAs: eventLog` named", async () => {
    const src = (mark: string): string => `
      system S { subdomain M { context C {
        aggregate Order { code: string }
        workflow Tally ${mark} { count: int }
      } } }
    `;
    const old = await parseString(src("eventSourced"));
    expect(codes(old.diagnostics)).toContain("loom.removed-event-sourced");
    expect(old.diagnostics.find((d) => d.code === "loom.removed-event-sourced")?.message).toContain(
      "persistedAs: eventLog",
    );
    const next = await parseString(src("persistedAs: eventLog"));
    expect(codes(next.diagnostics)).not.toContain("loom.removed-event-sourced");
  });

  it("a migration backfill's `=` is refused with `:=` named", async () => {
    const src = (op: string): string => `
      system S { subdomain M { context C { aggregate Order { code: string  label: string } } } }
      migration "fill" { Order.code ${op} label }
    `;
    const old = await parseString(src("="));
    expect(codes(old.diagnostics)).toContain("loom.removed-backfill-equals");
    expect(
      old.diagnostics.find((d) => d.code === "loom.removed-backfill-equals")?.message,
    ).toContain(":=");
    const next = await parseString(src(":="));
    expect(codes(next.diagnostics)).not.toContain("loom.removed-backfill-equals");
  });

  it("a named union's `|` is refused with `or` named", async () => {
    const src = (sep: string): string => `
      system S { subdomain M { context C {
        payload A { x: int }
        payload B { y: int }
        payload U = A ${sep} B
      } } }
    `;
    const old = await parseString(src("|"));
    expect(codes(old.diagnostics)).toContain("loom.removed-union-bar");
    expect(old.diagnostics.find((d) => d.code === "loom.removed-union-bar")?.message).toContain(
      "`or`",
    );
    const next = await parseString(src("or"));
    expect(codes(next.diagnostics)).not.toContain("loom.removed-union-bar");
  });
  describe("resources", () => {
    const resourceModel = (resource: string): string => `
      system S {
        subdomain M { context C { aggregate Order { code: string } } }
        storage pg { type: postgres }
        storage kv { type: redis }
        ${resource}
      }
    `;

    it.each(["snapshot", "replica"])("`kind: %s` is refused", async (kind) => {
      const { diagnostics } = await parseString(
        resourceModel(`resource r { for: C, kind: ${kind}, use: pg }`),
      );
      const hit = diagnostics.find((d) => d.code === "loom.removed-resource-kind");
      expect(hit?.message).toContain(`kind: ${kind}`);
    });

    it.each(["every: 100", "retain: 5"])("`%s` is refused", async (knob) => {
      const { diagnostics } = await parseString(
        resourceModel(`resource r { for: C, kind: eventLog, use: pg, ${knob} }`),
      );
      const hit = diagnostics.find((d) => d.code === "loom.removed-resource-knob");
      expect(hit?.message).toContain(knob.split(":")[0]!);
    });

    it("a unitless `ttl` is refused and a duration `ttl` is accepted", async () => {
      const bare = await parseString(
        resourceModel("resource r { for: C, kind: cache, use: kv, ttl: 60 }"),
      );
      expect(codes(bare.diagnostics)).toContain("loom.removed-resource-knob");
      const unit = await parseString(
        resourceModel("resource r { for: C, kind: cache, use: kv, ttl: 60s }"),
      );
      expect(codes(unit.diagnostics)).not.toContain("loom.removed-resource-knob");
    });
  });

  it.each(['in: "Europe/Paris"', "overlap: allow"])("a timer's `%s` is refused", async (clause) => {
    const src = (c: string): string => `
      system S {
        subdomain M { context C {
          aggregate Order { code: string }
          event Tick { at: datetime }
        } }
        timerSource nightly { for: Tick, cron: "0 2 * * *"${c} }
      }
    `;
    const old = await parseString(src(`, ${clause}`));
    const hit = old.diagnostics.find((d) => d.code === "loom.removed-timer-clause");
    expect(hit?.message).toContain(`no \`${clause.split(":")[0]}:\` clause`);
    const next = await parseString(src(""));
    expect(codes(next.diagnostics)).not.toContain("loom.removed-timer-clause");
  });

  const uiSrc = (ui: string, system = ""): string => `
    system S {
      ${system}
      ui Web { ${ui} }
    }
  `;

  it("a `layout` declaration is refused with `frame:` named", async () => {
    const { diagnostics } = await parseString(
      uiSrc('page Home { route: "/" body: Text { "x" } }', "layout Shell { main }"),
    );
    expect(codes(diagnostics)).toContain("loom.removed-layout");
    expect(diagnostics.find((d) => d.code === "loom.removed-layout")?.message).toContain("frame:");
  });

  it("a page's `layout:` is refused with `frame:` named", async () => {
    const { diagnostics } = await parseString(
      uiSrc('page Home { route: "/" layout: none body: Text { "x" } }'),
    );
    expect(codes(diagnostics)).toContain("loom.removed-layout");
  });

  it("a ui's `menu { }` block is refused with the frame's `nav:` named", async () => {
    const { diagnostics } = await parseString(
      uiSrc('page Home { route: "/" body: Text { "x" } } menu { section "Main" { link Home } }'),
    );
    expect(codes(diagnostics)).toContain("loom.removed-menu");
    expect(diagnostics.find((d) => d.code === "loom.removed-menu")?.message).toContain("nav:");
  });

  it("a page's `menu { }` metadata is refused", async () => {
    const { diagnostics } = await parseString(
      uiSrc('page Home { route: "/" menu { section: "Main" } body: Text { "x" } }'),
    );
    expect(codes(diagnostics)).toContain("loom.removed-menu");
  });

  it("a frame with a nav is accepted", async () => {
    const { diagnostics } = await parseString(
      uiSrc(
        'frame: Frame { nav: Nav { NavLink { Home() } } } page Home { route: "/" title: "Home" body: Text { "x" } }',
      ),
    );
    const c = codes(diagnostics);
    expect(c).not.toContain("loom.removed-layout");
    expect(c).not.toContain("loom.removed-menu");
  });
});

describe("`extern` after a handler's gates", () => {
  const src = (tail: string): string => `
    system S { subdomain M { context C {
      command Ping { n: int }
      commandHandler OnPing(cmd: Ping): int ${tail}
    } } }
  `;
  it("is refused on the word, with the order to write", async () => {
    for (const tail of ["requires cmd.n > 0 extern;", "requires true requires cmd.n > 0 extern;"]) {
      const { diagnostics } = await parseString(src(tail));
      expect(codes(diagnostics)).toEqual(["loom.removed-extern-last"]);
      expect(diagnostics[0]!.message).toContain("extern requires <expr>;");
    }
  });

  it("the signature, then `extern`, then the gates", async () => {
    const { diagnostics } = await parseString(src("extern requires true requires cmd.n > 0;"));
    expect(codes(diagnostics)).toEqual([]);
  });
});

describe("removed `repository` declaration", () => {
  const src = (decl: string): string => `
    system S { subdomain M { context C {
      aggregate Order { code: string  unique (code) }
      ${decl}
      workflow W { create() { let o = Order.getBy(code: "a") } }
    } } }
  `;
  it("is refused with the aggregate-name read spelling named", async () => {
    const { diagnostics } = await parseString(src("repository Orders for Order"));
    const d = diagnostics.find((x) => x.code === "loom.removed-repository");
    expect(d?.message).toContain("Order.get(id)");
  });

  it("an aggregate is read through its own name with no declaration", async () => {
    const { diagnostics } = await parseString(src(""));
    expect(codes(diagnostics)).not.toContain("loom.removed-repository");
    expect(codes(diagnostics)).not.toContain("loom.repository-unknown");
  });
});
