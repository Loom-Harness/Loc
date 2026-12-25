// The frontend ACL — "a 422's per-field errors land on the form field they
// name" — across the four TypeScript frontends.
//
// `react/frontend-acl-emit.test.ts` pins React's `applyServerErrors` by
// EXECUTING it against synthetic ProblemDetails.  A mapper written against the
// test author's idea of the wire passes a test written against the same idea,
// so this gate takes its input from OUTSIDE both the emitter and the test: the
// 422 body a BOOTED backend actually returned, recorded in the behavioural
// tier's wire golden (`test/behavioral/wire-golden/absent-optional.json`,
// verified against all seven legs).  Each target's emitted error mapper is
// transpiled and executed against that body, wrapped in the `ApiError` the
// target's own generated client throws, and must land the error on the form
// field the `pointer` names.
//
// React fronts the aggregate with a create form; the Vue, Svelte and Angular
// projects ship the same mapper beside a static page.  No page carries a string,
// so the mapper reads no translation runtime.

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

// --- the oracle: a 422 a booted backend returned -----------------------------

interface WireEntry {
  status: number;
  path: string;
  body: { errors?: { pointer: string; message: string; code?: string }[] } & Record<
    string,
    unknown
  >;
}

const GOLDEN = JSON.parse(
  fs.readFileSync(
    path.resolve(import.meta.dirname, "../../behavioral/wire-golden/absent-optional.json"),
    "utf8",
  ),
) as { entries: WireEntry[] };

const REJECTION = GOLDEN.entries.find(
  (e) => e.status === 422 && (e.body.errors?.some((x) => x.pointer) ?? false),
);
const FIELD_ERROR = REJECTION?.body.errors?.[0];

// The same aggregate the golden was recorded from — `absent-optional.ddd` — so
// the pointer names a field its create form holds.
const DOMAIN = `
  subdomain Work {
    context Tracker has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud {
        title: string
        estimate: int?
        invariant estimateNonNegative: estimate == null || estimate >= 0
      }
    }
  }
  api WorkApi has routes(of: Work)`;

// --- targets -----------------------------------------------------------------

type Mapper = (error: unknown) => Record<string, string>;

interface Target {
  readonly id: "react" | "vue" | "svelte" | "angular";
  readonly design: string;
  /** Build the executable mapper from the emitted tree. */
  readonly load: (files: ReadonlyMap<string, string>) => {
    map: Mapper;
    ApiError: new (status: number, message: string, body?: unknown) => unknown;
  };
}

/** The fields the aggregate's create form holds. */
const FORM_FIELDS: ReadonlySet<string> = new Set(["title", "estimate"]);

const TARGETS: readonly Target[] = [
  {
    id: "react",
    design: "shadcn",
    load: (files) => {
      const fn = evalModule(file(files, "web/src/lib/apply-server-errors.ts"), "applyServerErrors");
      return {
        ApiError: apiErrorOf(files, "web/src/api/client.ts"),
        map: (error) => {
          const out: Record<string, string> = {};
          (fn as (a: unknown) => unknown)({
            error,
            setError: (f: string, o: { message: string }) => {
              out[f] = o.message;
            },
            fieldMap: {},
          });
          return out;
        },
      };
    },
  },
  {
    id: "vue",
    design: "vuetify",
    load: (files) => {
      const src = file(files, "web/src/lib/form.ts");
      const fn = evalModule(
        `${classifierSource(src)}\nexport ${sliceBlock(src, "function applyServerError(")}\n${sliceBlock(src, "function pointerToPath(")}`,
        "applyServerError",
      );
      return {
        ApiError: apiErrorOf(files, "web/src/api/client.ts"),
        map: (error) => {
          const out: Record<string, string> = {};
          (fn as (e: unknown, s: (p: string, m: string) => void) => void)(error, (p, m) => {
            out[p] = m;
          });
          return out;
        },
      };
    },
  },
  {
    id: "svelte",
    design: "flowbite",
    load: (files) => {
      const src = file(files, "web/src/lib/forms.svelte.ts");
      const ApiErrorSrc = sliceBlock(
        file(files, "web/src/lib/api/client.ts"),
        "export class ApiError",
      );
      // The mapper is a method of the form object, closing over the form's
      // `errors` rune state; rebuild exactly that closure around it.  The
      // mapper tests `instanceof ApiError`, so the error is built from the
      // SAME class instance the mapper's module sees.
      const mod = `${ApiErrorSrc}
let errorEntries: Record<string, { message: string }> = {};
let failure: string | null = null;
${classifierSource(src)}
${sliceBlock(src, "function pointerToPath(")}
const form = { ${sliceBlock(src, "applyServerErrors(e: unknown) {")} };
function run(e: unknown) {
  errorEntries = {};
  form.applyServerErrors(e);
  return Object.fromEntries(Object.entries(errorEntries).map(([k, v]) => [k, v.message]));
}
export const loaded = { ApiError, run };`;
      const { ApiError, run } = evalModule(mod, "loaded") as {
        ApiError: never;
        run: (e: unknown) => Record<string, string>;
      };
      return { ApiError, map: run };
    },
  },
  {
    id: "angular",
    design: "primeng",
    load: (files) => {
      const fn = evalModule(file(files, "web/src/lib/server-errors.ts"), "placeServerErrors");
      return {
        ApiError: apiErrorOf(files, "web/src/api/client.ts"),
        // A Reactive `FormGroup` reduced to what the mapper touches: one control
        // per field of the form, recording the `server` error it is given.  A
        // pointer naming a field the form does not hold finds no control.
        map: (error) => {
          const out: Record<string, string> = {};
          const form = {
            get: (path: string) =>
              FORM_FIELDS.has(path)
                ? {
                    setErrors: (e: { server: string }) => {
                      out[path] = e.server;
                    },
                    markAsTouched: () => {},
                  }
                : null,
          };
          const message = (fn as (e: unknown, f: unknown) => string | null)(error, form);
          if (message !== null) out.__global = message;
          return out;
        },
      };
    },
  },
];

// --- harness -----------------------------------------------------------------

function file(files: ReadonlyMap<string, string>, p: string): string {
  const src = files.get(p);
  if (src === undefined) {
    throw new Error(
      `${p} not emitted (have ${[...files.keys()].filter((k) => k.startsWith("web/")).join(", ")})`,
    );
  }
  return src;
}

/** The emitted submit-failure classifier (`classifySubmitFailure` and the status
 *  table it reads), with `t` and `localizeProblem` stubbed to the English:
 *  localization is its own gate (`<target>/server-error-localizer.test.ts`);
 *  this harness is about WHICH field a pointer lands on. */
function classifierSource(src: string): string {
  const head = src.indexOf("const STATUS_PROBLEM_CODE");
  if (head < 0) throw new Error("no submit-failure classifier emitted");
  const table = src.slice(head, src.indexOf("export type SubmitFailure"));
  return `const t = (_code: string, fallback: string): string => fallback;
function localizeProblem(_code: string, fallback: string): string { return fallback; }
${table}
${sliceBlock(src, "export function classifySubmitFailure(")}`;
}

/** The text of the brace-delimited block that starts at `head` (inclusive). */
function sliceBlock(src: string, head: string): string {
  const start = src.indexOf(head);
  if (start < 0) throw new Error(`block not found: ${head}`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`unbalanced block: ${head}`);
}

/** Transpile a value-import-free TS module and return one export. */
function evalModule(src: string, name: string): unknown {
  const trimmed = src.replace(/^import type[^;]*;\s*$/gm, "");
  const js = ts.transpileModule(trimmed, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  return new Function("exports", "module", `${js}\nreturn exports.${name};`)(mod.exports, mod);
}

/** The target's OWN `ApiError` class, as its generated client throws it. */
function apiErrorOf(
  files: ReadonlyMap<string, string>,
  clientPath: string,
): new (
  status: number,
  message: string,
  body?: unknown,
) => unknown {
  return evalModule(
    sliceBlock(file(files, clientPath), "export class ApiError"),
    "ApiError",
  ) as never;
}

const system = (t: Target) =>
  bindUiApis(`
  system S {${DOMAIN}
    ui Web {
      framework: ${t.id}
      ${
        t.id === "react"
          ? 'page NewTicket { route: "/new" body: CreateForm { WorkApi.createTicket } }'
          : 'page NewTicket { route: "/new" state { q: string = "" } body: Stack { Text { q } } }'
      }
    }
    storage db { type: postgres }
    resource st { for: Tracker, kind: state, use: db }
    deployable api { platform: node contexts: [Tracker] dataSources: [st] serves: WorkApi port: 3000 }
    deployable web {
      platform: web
      design: ${t.design}
      targets: api
      ui: Web
      port: 3005
    }
  }`);

/** The wire pointer → the form's dot-path (`/price/amount` → `price.amount`). */
const fieldOf = (pointer: string): string => pointer.replace(/^\//, "").replaceAll("/", ".");

describe("frontend ACL — a booted backend's 422 lands on the field it names", () => {
  it("the oracle is a real per-field 422 (vacuity guard)", () => {
    expect(REJECTION, "absent-optional golden lost its 422").toBeDefined();
    expect(FIELD_ERROR?.pointer).toMatch(/^\/\w/);
    expect(FIELD_ERROR?.message.length).toBeGreaterThan(0);
  });

  for (const t of TARGETS) {
    it(`${t.id}`, async () => {
      const files = await generateSystemFiles(withPlurals(system(t)));
      const field = fieldOf(FIELD_ERROR!.pointer);
      expect(FORM_FIELDS).toContain(field);
      const { map, ApiError } = t.load(files);
      const thrown = new ApiError(
        REJECTION!.status,
        String(REJECTION!.body.title ?? "422"),
        REJECTION!.body,
      );
      expect(map(thrown), `${t.id}: the 422 did not land on the form field`).toEqual({
        [field]: FIELD_ERROR!.message,
      });
    });
  }
});
