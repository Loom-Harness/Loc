// ---------------------------------------------------------------------------
// `OperationForm` outside a `Modal`.
//
// (1) THE ROUTE ID IS BOUND.  Both op-form shapes fall back to the route `id`
//     when no in-scope record carries one, and spell the hook argument
//     `id ?? ""`.  The shell gates the whole `id` binding on `usesRouteId`
//     (React destructures `useParams<{ id: string }>()`), so a form that does
//     not mark it calls `use<Op><Agg>(id ?? "")` against a name the page never
//     bound — a TS2304 on a page whose route DOES declare `:id`.
//
// (2) THE FORM IS REACHABLE.  A bare op form records its `formOfs` state, from
//     which the shell emits the module-scope dialog component.  Unless the body
//     also renders it, the page is empty and the dialog is dead code.
//
// Both shapes, on React: a form writes through an api.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** The api's operation (no record in scope) vs `<inst>.<op>` (a QueryView data lambda). */
const SHAPES = {
  byName: `OperationForm { OpsApi.activateItem(id: id) }`,
  byInstance: `QueryView { of: OpsApi.getItemById(id: id), single: true, data: row => OperationForm { row.activate } }`,
} as const;

const sys = (body: string) =>
  bindUiApis(`
system OpForm {
  subdomain S {
    context Ops has handlers {
      aggregate Item {
        name: string
        active: bool
        operation activate(reason: string) { active := true }
      }
    }
  }
  ui App {
    framework: react
    page Detail(id: Item id) {
      route: "/items/:id"
      body: Stack { ${body} }
    }
  }
  api OpsApi has routes(of: S)
  storage primary { type: postgres }
  resource st { for: Ops, kind: state, use: primary }
  deployable api { platform: node contexts: [Ops] resources: [st] serves: OpsApi port: 4400 }
  deployable app { platform: web design: shadcn targets: api ui: App port: 3007 }
}`);

/** The emitted Detail page. */
async function detailPage(body: string): Promise<string> {
  const files = await generateSystemFiles(sys(body));
  const page = [...files].find(([p]) => /src\/pages\/.*detail\.tsx$/.test(p))?.[1] ?? "";
  expect(page, "no Detail page emitted").not.toBe("");
  return page;
}

/** The dialog AS RENDERED IN THE BODY — a call site, not the module-scope
 *  declaration the shell emits either way. */
const DIALOG_CALL = /<ActivateItemDialog mutation=\{ activateWrite \} id=\{[^}]*\} \/>/g;

describe("react — bare OperationForm", () => {
  it.each([
    ["the id the call gives", SHAPES.byName, 'id ?? ""'],
    ["the shown record's id", SHAPES.byInstance, 'item.data?.id ?? ""'],
  ])("writes to the record it names: %s", async (_shape, body, id) => {
    const src = await detailPage(body);
    expect(src).toContain(`<ActivateItemDialog mutation={ activateWrite } id={ ${id} }`);
    // … and the shell actually binds `id`.  Without `usesRouteId` this is the
    // TS2304: the page reads a name nothing declares.
    expect(src, "no route-id binding for the op form's id").toMatch(
      /const \{ id = "" \} = useParams<\{[^}]*id: string[^}]*\}>\(\)/,
    );
  });

  it.each(
    Object.entries(SHAPES),
  )("renders a reachable trigger (%s shape)", async (_shape, body) => {
    const src = await detailPage(body);
    // The shell always emits the dialog component — asserting its mere PRESENCE
    // would pass on dead module-scope code.  Assert the CALL SITE in the body.
    expect(src, "the op form's own dialog is never rendered").toMatch(DIALOG_CALL);
  });
});

it("a Modal-wrapped op form still renders ONE trigger — its authored label", async () => {
  const src = await detailPage(
    `Modal { trigger: Button { "Turn on" }, OperationForm { OpsApi.activateItem(id: id) } }`,
  );
  // `emitModal` walks the child for its recorded state and DISCARDS the markup,
  // rendering its own trigger; the child's default trigger must not survive
  // alongside it.
  expect(src.match(DIALOG_CALL)).toHaveLength(1);
  expect(src.match(/<DialogTrigger\b/g)).toHaveLength(1);
  expect(src).toMatch(/Turn on/);
});
