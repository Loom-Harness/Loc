// Census: a form answers a failed submit through the submit-failure rule
// (`src/generator/_frontend/submit-failure.ts`) and nowhere else.
//
// A refusal that is not a field error (403, 409, 5xx) and a call that got no
// answer at all show ONE message inside the form (`<form>-error`); they never
// reach a toast, the app-wide crash banner, a rethrow, or the console.
//
// What this asserts is mostly an ABSENCE in emitted source: no form submit's
// catch notifies, rethrows or logs.  No compile or booted tier observes an
// absence, so it is a string-tier claim by nature.  The VALUES are held
// elsewhere: the rule's table by `submit-failure.test.ts`, the booted forms by
// the behavioural UI leg over `test/behavioral/form-spec-ui.ddd`
// (`judgeTransportFailure`), and each runtime's decisions by its
// `server-error-localizer.test.ts`.
//
// The census runs over GENERATED output:
//
//   1. for every pack of the four TypeScript frameworks, the emitted runtime
//      carries the status table the rule names, the same JSON the emitter
//      interpolates from `STATUS_PROBLEM_CODE`;
//   2. for every pack whose pages hold forms (`PACK_FAMILY_FACTS`), every catch
//      block in a page or component is a bare call into the runtime (no toast,
//      no `throw`, no `console`), and every page that runs the runtime renders
//      the form's message element.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FALLBACK_PROBLEM_CODE,
  LIVE_STATUS_PROBLEM_CODE,
  STATUS_PROBLEM_CODE,
} from "../../../src/generator/_frontend/submit-failure.js";
import { PACK_FAMILY_FACTS } from "../../../src/platform/target-facts.js";
import { packFormatForBuiltin } from "../../../src/util/builtin-formats.js";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { applyFrontend } from "../../behavioral/frontend-fixture.mjs";

const FIXTURE = readFileSync("test/behavioral/form-spec-ui.ddd", "utf8");

/** The runtime module a form calls into, per framework. */
const RUNTIME: Record<string, string> = {
  react: "src/lib/apply-server-errors.ts",
  vue: "src/lib/form.ts",
  svelte: "src/lib/forms.svelte.ts",
  angular: "src/lib/server-errors.ts",
};

/** The framework a design pack's `format` renders. */
const FORMAT_FRAMEWORK: Record<string, string | undefined> = {
  tsx: "react",
  vue: "vue",
  svelte: "svelte",
  angular: "angular",
};

const PACKS = Object.entries(PACK_FAMILY_FACTS).flatMap(([pack, { frozen }]) => {
  const framework = FORMAT_FRAMEWORK[packFormatForBuiltin(pack) ?? ""];
  return framework ? [{ name: `${framework}/${pack}`, framework, pack, frozen }] : [];
});

/** One served aggregate and a static page: the runtime a frontend ships does not
 *  depend on what its pages hold. */
const staticApp = (framework: string, pack: string) => `
system Runtime {
  subdomain S { context C has handlers { aggregate Item has crud { name: string } } }
  api ItemApi has routes(of: S)
  ui WebApp {
    framework: ${framework}
    page Home { route: "/" body: Heading { "Items" } }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node contexts: [C] resources: [st] serves: ItemApi port: 3000 }
  deployable webApp { platform: web design: ${pack} targets: api ui: WebApp port: 3001 }
}
`;

/** The catch blocks of a source: each `catch (x) { … }` up to its closing
 *  brace on a line of its own (every emitted catch is flat). */
function catchBlocks(src: string): string[] {
  return [...src.matchAll(/catch \((\w+)\) \{([\s\S]*?)\n\s*\}/g)].map((m) => m[2]!);
}

/** Anything a failed submit must not reach. */
const FORBIDDEN =
  /\b(toast|toaster|notifications|enqueueSnackbar|pushToast|snackBar|console|AppErrorHandler|handleError)\b|\bthrow\b/;

describe("submit failure census", () => {
  it("covers a pack of every framework", () => {
    expect([...new Set(PACKS.map((c) => c.framework))].sort()).toEqual([
      "angular",
      "react",
      "svelte",
      "vue",
    ]);
  });

  it.each(PACKS.map((c) => [c.name, c] as const))(
    "%s: the runtime carries the rule's status table",
    async (_name, c) => {
      // The live app holds the runtime only where a form calls it.
      const files = await generateSystemFiles(
        c.frozen
          ? staticApp(c.framework, c.pack)
          : forReferencePair(applyFrontend(FIXTURE, c.framework, c.pack)),
      );
      const runtime = files.get(`web_app/${RUNTIME[c.framework]}`);
      expect(runtime, `${c.name}: ${RUNTIME[c.framework]} is not emitted`).toBeDefined();
      expect(runtime).toContain(
        `const STATUS_PROBLEM_CODE: Readonly<Record<number, string>> = ${JSON.stringify(c.framework === "react" ? LIVE_STATUS_PROBLEM_CODE : STATUS_PROBLEM_CODE)};`,
      );
      expect(runtime).toContain(
        `const FALLBACK_PROBLEM_CODE = ${JSON.stringify(FALLBACK_PROBLEM_CODE)};`,
      );
    },
    120_000,
  );

  it.each(PACKS.filter((c) => !c.frozen).map((c) => [c.name, c] as const))(
    "%s answers a failed submit inside the form only",
    async (_name, c) => {
      const files = await generateSystemFiles(
        forReferencePair(applyFrontend(FIXTURE, c.framework, c.pack)),
      );
      const sources = [...files].filter(([p]) =>
        /^web_app\/src\/(pages|components)\/.*\.tsx$/.test(p),
      );
      expect(sources.length, `${c.name}: no page or component emitted`).toBeGreaterThan(0);
      let runs = 0;
      for (const [path, src] of sources) {
        for (const body of catchBlocks(src)) {
          expect(
            body,
            `${path}: a catch block reaches a toast, a rethrow or the console`,
          ).not.toMatch(FORBIDDEN);
        }
        if (/applyServerErrors\(/.test(src)) {
          runs++;
          expect(src, `${path}: runs the submit runtime but renders no form message`).toMatch(
            /<FormFailure /,
          );
        }
      }
      expect(runs, `${c.name}: no page runs the submit runtime`).toBeGreaterThan(0);
    },
    120_000,
  );
});
