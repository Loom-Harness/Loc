// `loom.audit-actor-compared`: a predicate over the audit store runs on the
// stored actor, so it may only test it for absence
// (`src/ir/validate/checks/audit-actor-checks.ts`).

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (criterion: string) => `system S {
  roles { admin }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    aggregate Note is changeAudited has crud { body: string }
    ${criterion}
    policy { read AuditEntry requires currentUser.role == admin }
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] dataSources: [state] serves: WorkApi port: 4000 auth: required }
}`;

async function refusals(criterion: string): Promise<number> {
  const { model: ast, errors } = await parseString(model(criterion));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(ast)).filter((d) => d.code === "loom.audit-actor-compared")
    .length;
}

describe("the stored actor in a predicate over AuditEntry", () => {
  it.each([
    ["a client's value", "criterion By(who: json) of AuditEntry = actor == who"],
    ["for difference", "criterion By(who: json) of AuditEntry = actor != who"],
    ["through `this`", "criterion By(who: json) of AuditEntry = this.actor != who"],
    [
      "beside a null test",
      "criterion By(who: json) of AuditEntry = actor != null and actor == who",
    ],
  ])("is refused compared with %s", async (_what, criterion) => {
    expect(await refusals(criterion)).toBe(1);
  });

  it.each([
    ["absence", "criterion System() of AuditEntry = actor == null"],
    [
      "the other fields",
      'criterion About(t: string) of AuditEntry = targetId == t and action != "x"',
    ],
  ])("may test %s", async (_what, criterion) => {
    expect(await refusals(criterion)).toBe(0);
  });
});
