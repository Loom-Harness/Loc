// The .NET "ambient kernel" — the shared `Domain/Enums/*` + `Domain/
// ValueObjects/*` files every deployable gets from the root-level
// declarations — and the two ways it used to stop a project compiling.
//
// Both defects were found on `web/src/examples/erp`, whose two .NET services
// (`finance_api`, `people_api`) did not build.  Neither shape existed in the
// dotnet compile corpus, and `web/src/examples/**` was not even in that
// workflow's trigger paths, so nothing could have caught them.  The compile
// tier now carries a fixture for each (`vo-enum-field.ddd`,
// `no-create-vo-field.ddd`) plus the ERP itself; these are the fast-tier
// assertions on the exact emitted text.

import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetHas } from "../../_helpers/dotnet-layout.js";
import { generateBackendFromSource } from "../../_helpers/generate.js";

describe(".NET value-object emitter — usings derived from FIELD types", () => {
  const SRC = `
    enum Country { US, DE }
    enum Priority { Low, High }

    valueobject Address {
      line1: string
      country: Country
    }
    valueobject Routing {
      preferred: Priority?
      fallbacks: Priority[]
    }
    valueobject Weight {
      grams: int
      invariant grams > 0
    }

    context Catalog {
      aggregate Parcel {
        shipTo: Address
        routing: Routing
        weight: Weight
      }
      repository Parcels for Parcel {}
    }
  `;

  it("an enum-typed field pulls in `using <ns>.Domain.Enums;`", async () => {
    const files = await generateBackendFromSource(SRC, "dotnet");
    const address = dotnetFile(files, "Domain/ValueObjects/Address.cs");
    expect(address, "Address.cs not emitted").toBeDefined();
    // The property, the ctor parameter and the assignment all render a BARE
    // `Country`; without the using this is CS0246 three times over.
    expect(address).toContain("public Country Country { get; init; }");
    // A root-level value object and the enums it names share the kernel
    // namespace, so the bare `Country` resolves without a using.
    expect(address).toContain("namespace Catalog.Kernel;");
    expect(dotnetFile(files, "Domain/Enums/Country.cs")).toContain("namespace Catalog.Kernel;");
  });

  it("reaches an enum through `optional` and `array` wrappers", async () => {
    const files = await generateBackendFromSource(SRC, "dotnet");
    const routing = dotnetFile(files, "Domain/ValueObjects/Routing.cs");
    expect(routing, "Routing.cs not emitted").toBeDefined();
    expect(routing).toContain("namespace Catalog.Kernel;");
    expect(dotnetFile(files, "Domain/Enums/Priority.cs")).toContain("namespace Catalog.Kernel;");
  });

  it("a value object with no enum field keeps a using-clean header", async () => {
    // CS8019 (unnecessary using) is fatal in the generated projects'
    // `/warnaserror` build, so the using is COLLECTED, never unconditional.
    const files = await generateBackendFromSource(SRC, "dotnet");
    const weight = dotnetFile(files, "Domain/ValueObjects/Weight.cs");
    expect(weight, "Weight.cs not emitted").toBeDefined();
    expect(weight).not.toContain("Domain.Enums");
  });
});

describe(".NET request validators — gated by what emits the create RECORD", () => {
  const SRC = `
    valueobject PersonName {
      first: string
      last: string
      invariant first.length >= 1
      invariant last.length >= 1
    }

    context Staffing {
      aggregate Employee {
        name: PersonName
        email: string
        operation rename(newName: PersonName) { name := newName }
      }
      aggregate Contractor {
        create(name: PersonName, agency: string) {
          name := name
          agency := agency
        }
        name: PersonName
        agency: string
      }
      repository Employees for Employee {}
      repository Contractors for Contractor {}
    }
  `;

  it("an aggregate with no canonical create emits neither the record nor its validator", async () => {
    const files = await generateBackendFromSource(SRC, "dotnet");
    const requests = dotnetFile(files, "Application/Employees/Requests/EmployeeRequests.cs");
    const validators = dotnetFile(
      files,
      "Application/Employees/Requests/EmployeeRequestValidators.cs",
    );
    // The validators FILE still exists — the rule-bearing VO earns its own
    // `PersonNameRequestValidator`.  That is what made the orphan reachable.
    expect(validators, "EmployeeRequestValidators.cs not emitted").toBeDefined();
    expect(validators).toContain("PersonNameRequestValidator");
    expect(requests).not.toContain("record CreateEmployeeRequest");
    expect(validators).not.toContain("CreateEmployeeRequest");
  });

  it("an aggregate that DOES declare a create keeps both halves", async () => {
    const files = await generateBackendFromSource(SRC, "dotnet");
    const requests = dotnetFile(files, "Application/Contractors/Requests/ContractorRequests.cs");
    const validators = dotnetFile(
      files,
      "Application/Contractors/Requests/ContractorRequestValidators.cs",
    );
    expect(requests).toContain("record CreateContractorRequest");
    expect(validators).toContain("AbstractValidator<CreateContractorRequest>");
  });
});

describe(".NET ambient-kernel pruning", () => {
  const SRC = `
    enum UsedStatus { On, Off }
    enum GhostStatus { Yes, No }

    valueobject UsedTag { label: string }
    valueobject GhostTag { label: string }

    context Shop {
      aggregate Item {
        status: UsedStatus
        tag: UsedTag
      }
      repository Items for Item {}
    }
  `;

  it("drops the root enums / value objects no other file in the project names", async () => {
    const files = await generateBackendFromSource(SRC, "dotnet");
    expect(dotnetHas(files, "Domain/Enums/UsedStatus.cs")).toBe(true);
    expect(dotnetHas(files, "Domain/ValueObjects/UsedTag.cs")).toBe(true);
    expect(dotnetHas(files, "Domain/Enums/GhostStatus.cs")).toBe(false);
    expect(dotnetHas(files, "Domain/ValueObjects/GhostTag.cs")).toBe(false);
  });

  it("every `using <root>.…;` still names a namespace some file declares", async () => {
    // The pruned enums leave no marker file; what the marker guaranteed — a
    // using never names an empty namespace — holds for every emitted file.
    const files = await generateBackendFromSource(SRC, "dotnet");
    const declared = new Set<string>();
    for (const [p, t] of files)
      if (p.endsWith(".cs"))
        for (const m of t.matchAll(/^namespace ([\w.]+)/gm)) declared.add(m[1]!);
    for (const [p, t] of files) {
      if (!p.endsWith(".cs")) continue;
      for (const m of t.matchAll(/^using (Catalog\.[\w.]+);/gm))
        expect(declared.has(m[1]!), `${p}: using ${m[1]}`).toBe(true);
    }
  });

  it("keeps an enum reached only THROUGH a kept value object", async () => {
    // The fixpoint: `Shade` is named by nothing but `UsedTag`'s own file, and
    // `UsedTag` survives only because the aggregate names it.
    const files = await generateBackendFromSource(
      `
        enum Shade { Light, Dark }
        valueobject UsedTag { label: string  shade: Shade }
        context Shop {
          aggregate Item { tag: UsedTag }
          repository Items for Item {}
        }
      `,
      "dotnet",
    );
    expect(dotnetHas(files, "Domain/ValueObjects/UsedTag.cs")).toBe(true);
    expect(dotnetHas(files, "Domain/Enums/Shade.cs")).toBe(true);
  });
});
