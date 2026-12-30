// `loom.default-reads-no-user`: a default that reads a claim of the caller is refused where
// it would fill in with nobody signed in.  Before, the row was stored with `""` or `0`.
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.default-reads-no-user";

interface Shape {
  /** The default of `Note.owner`. */
  owner?: string;
  /** What the handler of `AddNote` runs. */
  adds?: string;
  /** What the listener runs. */
  hears?: string;
  /** More members of the context. */
  more?: string;
}

const model = ({ owner = "currentUser.id", adds, hears, more = "" }: Shape) => `
system S {
  roles { clerk }
  user { id: string  role: string  level: int  desk: string? }
  auth { provider: keycloak  enforcement: opt }
  user Robot { role: clerk }
  subdomain Core {
    context Work has handlers {
      event Closed { at: datetime }
      event Tick { at: datetime }
      aggregate Trail is appendOnly { by: string = currentUser.id  title: string }
      aggregate Job has crud {
        title: string
        operation close() { emit Closed { at: now() } }
        observe onUpdate { Trail.create(title: title) }
      }
      aggregate Note has crud { owner: string = ${owner}  text: string }
      command AddNote { text: string }
      commandHandler AddNote(c: AddNote) { ${adds ?? "let n = Note.create(text: c.text)"} }
      command Label { by: string = currentUser.id  text: string }
      commandHandler Label(c: Label) { let n = Note.create(owner: c.by, text: c.text) }
      command Close { job: Job id }
      commandHandler Close(c: Close) { let j = Job.get(c.job)  j.close() }
      workflow follow { on(e: Closed) { ${hears ?? 'send AddNote { text: "x" }'} } }
      ${more}
    }
  }
  api A has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  timerSource beat { for: Tick, every: 7m }
  deployable d { platform: node  contexts: [Work]  resources: [st]  serves: A  port: 4000  auth: required }
}
language Domain { term Job { plural: Jobs } term Note { plural: Notes } term Trail { plural: Trails } }
`;

async function found(shape: Shape): Promise<string[]> {
  const { model: ast, errors } = await parseString(model(shape));
  expect(errors).toEqual([]);
  const diags = validateLoomModel(enrichLoomModel(lowerModel(ast)));
  expect(diags.filter((d) => d.severity === "error" && d.code !== CODE)).toEqual([]);
  return diags.filter((d) => d.code === CODE).map((d) => d.message);
}

describe(CODE, () => {
  it("refuses a row that a listener's command creates, and names both ways out", async () => {
    const [message, ...others] = await found({});
    expect(others).toEqual([]);
    expect(message).toContain(
      "'Note.owner' reads `currentUser.id`, but 'follow' runs for no signed-in user",
    );
    expect(message).toContain("`Note.create(…)` leaves it empty. Write the value there");
    expect(message).toContain("`currentUser.isSystem ? … : currentUser.id`");
  });

  it("takes both ways out", async () => {
    expect(await found({ adds: 'let n = Note.create(owner: "system", text: c.text)' })).toEqual([]);
    expect(await found({ owner: 'currentUser.isSystem ? "system" : currentUser.id' })).toEqual([]);
  });

  it("refuses a command whose own default reads the user", async () => {
    const [message] = await found({ hears: 'send Label { text: "x" }' });
    expect(message).toContain("'Label.by' reads `currentUser.id`");
    expect(message).toContain("`send Label { … }` leaves it empty");
    expect(await found({ hears: 'send Label { by: "system", text: "x" }' })).toEqual([]);
  });

  it("refuses a row that an observer of the listener's write appends", async () => {
    const [message] = await found({
      hears: "for j in Job.all(Every) { send Close { job: j.id } }",
      more: "criterion Every of Job = true",
    });
    expect(message).toContain("'Trail.by' reads `currentUser.id`");
    expect(message).toContain("`Trail.create(…)` in the observer of 'Job'");
  });

  it("knows the cause of an event by its id and role, not by another claim", async () => {
    const hears = 'with currentUser = cause { send AddNote { text: "x" } }';
    expect(await found({ hears })).toEqual([]);
    const [message] = await found({ hears, owner: "string(currentUser.level)" });
    expect(message).toContain("the user who caused the event");
    // A tick has no cause.
    const more = `workflow tick { on(t: Tick) { ${hears} } }`;
    expect(await found({ hears: 'send Label { by: "b", text: "x" }', more })).toHaveLength(1);
  });

  it("asks the same of a service principal, whoever enters it", async () => {
    const adds = "with currentUser = Robot { let n = Note.create(text: c.text) }";
    expect(await found({ adds })).toEqual([]);
    const said = await found({ adds, owner: "string(currentUser.level)" });
    expect(said.length).toBeGreaterThan(0);
    expect(said[0]).toContain("the service principal 'Robot'");
  });

  it("refuses a seed row, which is created before anyone signs in", async () => {
    const quiet = { hears: 'send Label { by: "b", text: "x" }' };
    const [message] = await found({ ...quiet, more: 'seed default { Note { text: "s" } }' });
    expect(message).toContain("Write it in the row: `Note { owner: … }`");
    expect(
      await found({ ...quiet, more: 'seed default { Note { owner: "o", text: "s" } }' }),
    ).toEqual([]);
  });

  it("leaves alone a default that answers a value of its own", async () => {
    for (const owner of ['currentUser.desk ?? "none"', 'currentUser.role == clerk ? "a" : "b"'])
      expect(await found({ owner })).toEqual([]);
  });
});
