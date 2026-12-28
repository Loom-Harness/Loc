// Gate for D-REF-ADMISSION (docs/decisions).
// `loom.tenancy-ref-unresolvable` (docs/tenancy.md → "Reference admission"): a
// persisted reference to an aggregate of another context the deployable does
// not reach (no backend, a frozen backend or another deployable) is stored
// unchecked.  Under `enforcement: denyByDefault` the
// model does not compile; under `opt` a tenant-scoped target is reported and
// compiles.  A severity is a fact about validation, which no booted tier
// observes; what a checked reference answers is the corpus fixture
// `foreign-id-check`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const model = (enforcement: string): string => `
system S {
  user { id: string  tenantId: string }
  auth { ${enforcement}  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain M {
    tenancy using Org
    context A has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { number: string }
    }
    context B has handlers {
      aggregate Claim is tenantOwned has crud { invoice: Invoice id }
    }
  }
}`;

async function unresolvable(enforcement: string) {
  const { model: m } = await parseString(model(enforcement), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(m))).filter(
    (d) => d.code === "loom.tenancy-ref-unresolvable",
  );
}

describe("loom.tenancy-ref-unresolvable severity follows enforcement", () => {
  it("is an error under the default (denyByDefault) enforcement", async () => {
    const diags = await unresolvable("");
    expect(diags.map((d) => d.severity)).toEqual(["error"]);
    expect(diags[0]!.source).toBe("B/aggregate Claim.invoice");
  });

  it("is a warning under enforcement: opt", async () => {
    expect((await unresolvable("enforcement: opt")).map((d) => d.severity)).toEqual(["warning"]);
  });
});

const hosted = (enforcement: string, deployables: string): string => `
system S {
  user { id: string  tenantId: string }
  auth { ${enforcement}  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain M {
    tenancy using Org
    context A has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { number: string }
      aggregate Region has crud { name: string }
    }
    context B has handlers {
      aggregate Claim is tenantOwned has crud { invoice: A.Invoice id  region: A.Region id }
    }
  }
  api MApi has routes(of: M)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  resource bElsewhere { for: B, kind: state, use: pg2 }
  ${deployables}
}`;

async function hostedDiags(enforcement: string, deployables: string) {
  const { model: m } = await parseString(hosted(enforcement, deployables), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(m))).filter(
    (d) => d.code === "loom.tenancy-ref-unresolvable",
  );
}

describe("a reference into another context the deployable reaches is checked on save", () => {
  it("reports nothing when the live backend hosts the producer on the writer's storage", async () => {
    const d = `deployable api { platform: node  contexts: [A, B]  dataSources: [aState, bState]  serves: MApi  port: 3000  auth: required tenant: user.tenantId }`;
    expect(await hostedDiags("", d)).toEqual([]);
  });

  it("refuses every unreachable reference under denyByDefault, naming the fixes", async () => {
    const d = `deployable api { platform: node  contexts: [B]  dataSources: [bState]  serves: MApi  port: 3000  auth: required tenant: user.tenantId }
  deployable other { platform: node  contexts: [A]  dataSources: [aState]  port: 3001  serves: none }`;
    const diags = await hostedDiags("", d);
    expect(diags.map((x) => [x.severity, x.source])).toEqual([
      ["error", "B/aggregate Claim.invoice"],
      ["error", "B/aggregate Claim.region"],
    ]);
    expect(diags[1]!.message).toContain(
      "Host 'A' and 'B' in one deployable, move the reference into 'A' beside 'Region'",
    );
  });

  it("warns on a tenant-scoped unreachable target under opt and errors on any other", async () => {
    const d = `deployable api { platform: node  contexts: [B]  dataSources: [bState]  serves: MApi  port: 3000  auth: required tenant: user.tenantId }
  deployable other { platform: node  contexts: [A]  dataSources: [aState]  port: 3001  serves: none }`;
    const diags = await hostedDiags("enforcement: opt", d);
    expect(diags.map((x) => [x.severity, x.source])).toEqual([
      ["warning", "B/aggregate Claim.invoice"],
      ["error", "B/aggregate Claim.region"],
    ]);
  });

  it("checks a target on another storage of the deployable through its read port", async () => {
    const d = `deployable api { platform: node  contexts: [A, B]  dataSources: [aState, bElsewhere]  serves: MApi  port: 3000  auth: required tenant: user.tenantId }`;
    expect(await hostedDiags("", d)).toEqual([]);
  });

  it("keeps the context-local reach on a frozen backend, which renders no foreign check", async () => {
    const d = `deployable api { platform: python  contexts: [A, B]  dataSources: [aState, bState]  serves: MApi  port: 3000  auth: required tenant: user.tenantId }`;
    const diags = await hostedDiags("", d);
    expect(diags.map((x) => [x.severity, x.source])).toEqual([
      ["error", "B/aggregate Claim.invoice"],
    ]);
  });
});

// What a workflow's state and a folded row hold is asked for on save as well
// (`stateReferences`), so a target the deployable does not host is reported alike.
const stateful = (enforcement: string, note: string, deployables: string): string => `
system S {
  user { id: string  tenantId: string }
  auth { ${enforcement}  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain M {
    tenancy using Org
    context D has handlers { aggregate Org has crud { name: string }  aggregate Region has crud { name: string } }
    context A has handlers, multitenancy {
      aggregate Note has crud { text: string }
      published event Filed { note: Note id }
      channel Files { carries: Filed  delivery: queue  retention: work }
    }
    context B has handlers, multitenancy {
      workflow Review {
        note: ${note}
        region: D.Region id?
        create(e: A.Filed) by e.note { }
      }
      projection Tally keyed by note {
        note: ${note}
        seen: int
        on(e: A.Filed) { seen := seen + 1 }
      }
    }
  }
  storage pg { type: postgres }
  storage bus { type: rabbitmq }
  channelSource files { for: Files, use: bus }
  resource dState { for: D, kind: state, use: pg }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  ${deployables}
}`;

describe("a reference a workflow's state or a folded row holds", () => {
  const APART = `deployable one { platform: node  contexts: [D, A]  dataSources: [dState, aState]  channels: [files]  serves: none  port: 3000  auth: required tenant: user.tenantId }
  deployable two { platform: node  contexts: [B]  dataSources: [bState]  channels: [files]  serves: none  port: 3001  auth: required }`;
  const TOGETHER = `deployable one { platform: node  contexts: [D, A, B]  dataSources: [dState, aState, bState]  serves: none  port: 3000  auth: required tenant: user.tenantId }`;
  const found = async (enforcement: string, note: string, deployables: string) => {
    const { model: m } = await parseString(stateful(enforcement, note, deployables), {
      validate: false,
    });
    return validateLoomModel(enrichLoomModel(lowerModel(m)))
      .filter((d) => d.code === "loom.tenancy-ref-unresolvable")
      .map((d) => [d.severity, d.source]);
  };

  it("is refused where the deployable does not host the target", async () => {
    expect(await found("", "A.Note id", APART)).toEqual([
      ["error", "B/workflow Review.note"],
      ["error", "B/projection Tally.note"],
    ]);
  });

  it("is a warning under enforcement: opt", async () => {
    expect(await found("enforcement: opt", "A.Note id", APART)).toEqual([
      ["warning", "B/workflow Review.note"],
      ["warning", "B/projection Tally.note"],
    ]);
  });

  it("is let through when the field says `unchecked` or the target is hosted", async () => {
    expect(await found("", "A.Note id unchecked", APART)).toEqual([]);
    expect(await found("", "A.Note id", TOGETHER)).toEqual([]);
  });
});
