// `loom.anonymous-route-tenant-data` on what a route WRITES: a `requires true`
// entry has no tenant, so it may start no workflow that keeps an instance and
// reach no tenant-owned row, itself or through a command it sends.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const model = (body: string, opts: { routes?: string; tenancy?: boolean } = {}) => {
  const { routes = "", tenancy = true } = opts;
  return `
system Desks {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    ${tenancy ? "tenancy using Org" : ""}
    context Desk has handlers {
      aggregate Org has crud { name: string }
      aggregate Topic has crud {
        label: string
        operation say() { emit Said { topic: this.id } }
      }
      aggregate Note ${tenancy ? "is tenantOwned" : ""} { text: string  create(text: string) { text := text } }
      event Said { topic: Topic id }
      channel Live { carries: [Said]  delivery: broadcast  retention: ephemeral }
      command Keep { text: string }
      commandHandler Keep(c: Keep) { let n = Note.create(text: c.text) }
      policy { write Org requires currentUser.id == "root" }
      ${body}
    }
  }
  api A ${routes ? `{ ${routes} }` : "has routes(of: S)"}
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d {
    platform: node contexts: [Desk] dataSources: [st] serves: A port: 4000
    auth: required ${tenancy ? "tenant: user.tenantId" : ""}
  }
}
language Domain {
  term Org { plural: Orgs } term Topic { plural: Topics } term Note { plural: Notes }
  term Contact { plural: Contacts }
}`;
};

/** The routes the check refuses, each with the rows it names. */
async function refused(src: string): Promise<string[]> {
  const { model: ast, errors } = await parseString(src, { validate: true });
  expect(errors).toEqual([]);
  const found = validateLoomModel(enrichLoomModel(lowerModel(ast))).filter(
    (d) => d.severity === "error",
  );
  expect(found.map((d) => d.code)).toEqual(found.map(() => "loom.anonymous-route-tenant-data"));
  return found.map((d) => {
    const [, route, names] = /^(\S+ \S+) is answered.*? rows of (.*?)\. /.exec(d.message)!;
    return `${route}: ${names}`;
  });
}

const START = "POST /api/workflows/contact";
const keeping = (gate: string) => `workflow Contact {
  topicId: Topic id
  text: string
  create(topicId: Topic id, message: string) requires ${gate} { text := message }
}`;
const LEAVE = `command Leave { text: string }
  commandHandler Leave(c: Leave) requires true`;
const ROUTED = { routes: 'route POST "/leave" send Desk.Leave' };

describe("a route answered without sign-in is refused when it", () => {
  it("starts a workflow that keeps an instance", async () => {
    expect(await refused(model(keeping("true")))).toEqual([`${START}: 'Contact'`]);
  });

  it("sends a command whose handler writes a tenant-owned row", async () => {
    const wf =
      "workflow Contact { create(text: string) requires true { send Keep { text: text } } }";
    expect(await refused(model(wf))).toEqual([`${START}: 'Note'`]);
  });

  it("creates a tenant-owned row in its own body", async () => {
    const body = `${LEAVE} { let n = Note.create(text: c.text) }`;
    expect(await refused(model(body, ROUTED))).toEqual(["POST /api/leave: 'Note'"]);
  });
});

describe("stays valid:", () => {
  it.each([
    ["the same start behind a gate on the caller", keeping('currentUser.id != ""')],
    [
      "a workflow that keeps no instance and writes shared rows",
      "workflow Contact { create(label: string) requires true { send CreateTopic { label: label } } }",
    ],
    [
      "an instance started by an event an anonymous request raised",
      `workflow Contact { topicId: Topic id  create(s: Said) by s.topic { } }
       workflow Poke { create(id: Topic id) requires true { send SayTopic { id: id } } }`,
    ],
  ])("%s", async (_, body) => {
    expect(await refused(model(body))).toEqual([]);
  });

  it("every one of them without a tenancy", async () => {
    expect(await refused(model(keeping("true"), { tenancy: false }))).toEqual([]);
    const body = `${LEAVE} { let n = Note.create(text: c.text) }`;
    expect(await refused(model(body, { ...ROUTED, tenancy: false }))).toEqual([]);
  });
});
