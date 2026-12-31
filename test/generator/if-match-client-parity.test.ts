// The client half of the optimistic-concurrency precondition — which frontends
// actually send `If-Match`.
//
// All five backends read the header and guard the `versioned` update on it.
// Without the header `parseIfMatch(undefined, current)` falls back to the
// version the server has just loaded itself — so the guard matches by
// construction and catches nothing a user can cause.  A lost update (two people
// open the same record, both save, the second silently overwrites) is exactly
// the case it exists for, and `docs/language.md` promises a `token` field is
// "sent as an optimistic-concurrency precondition".
//
// The gate is a per-frontend TABLE rather than one sweep: the frontends call the
// API in different idioms, and a generic "does the emitted text contain
// If-Match" matcher would pass on a frontend that merely mentions it in a
// comment.  Each row names the file and the exact call shape.  The api client is
// emitted whatever the pages show, so a frozen frontend has a static page.
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const backend = `
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  api CApi has routes(of: S)
  deployable api { platform: node, contexts: [C], resources: [r], serves: CApi, port: 3000 }
`;

const model = (framework: string) =>
  bindUiApis(`
system OccDemo {
  subdomain S {
    context C has handlers {
      aggregate Doc is optimisticallyConcurrent has crud {
        title: string
        body: string
      }
    }
  }
${backend}
  ui Web ${framework === "react" ? "has pages(of: [CApi]), home " : ""}{
    framework: ${framework}
    ${framework === "react" ? "" : 'page Home { route: "/" body: Text { "Docs" } }'}
  }
  deployable web { platform: web${designClauseFor(framework)}, targets: api, ui: Web, port: 3001 }
}
`);

/** Frontends that send the precondition, and the emitted call that proves it. */
const SENDS: Record<string, { file: RegExp; call: RegExp }> = {
  react: {
    file: /src\/api\/doc\.ts$/,
    // The draft builds the header (`kit/react/src/platform/draft.ts`) from the
    // version of the read this hook names; `test/kit/react-draft.test.ts` runs it.
    call: /api\.post\(`\/docs\/\$\{pathSegment\(to\.id\)\}\/update`, input, headers\);\s*\}, \(to\) => \["docs", to\.id\]\)/,
  },
  vue: {
    file: /src\/api\/doc\.ts$/,
    call: /api\.post\(`\/docs\/\$\{pathSegment\(toValue\(id\)\)\}\/update`, input, ifMatch\(loaded\?\.rowVersion\)\)/,
  },
  svelte: {
    file: /api\/doc\.ts$/,
    call: /api\.post\(`\/docs\/\$\{pathSegment\(id\(\)\)\}\/update`, input, ifMatch\(loaded\?\.rowVersion\)\)/,
  },
  angular: {
    file: /src\/api\/doc\.ts$/,
    call: /service\.update\(id, input, ifMatch\(queryClient\.getQueryData<DocResponse>\(\["doc", id\]\)\?\.rowVersion\)\)/,
  },
};

describe("If-Match: the generated client sends the precondition it promises", () => {
  it.each(Object.keys(SENDS))("%s", async (framework) => {
    const files = await generateSystemFiles(withPlurals(model(framework)));
    const { file, call } = SENDS[framework]!;
    const matching = [...files].filter(([p]) => file.test(p));
    expect(
      matching.map(([p]) => p),
      `${framework}: no api module matched ${file}`,
    ).not.toEqual([]);
    expect(
      matching.some(([, t]) => call.test(t)),
      `${framework}: the update call carries no If-Match precondition`,
    ).toBe(true);
  }, 90_000);

  it("the precondition rides the guarded write only", async () => {
    // The backends guard `update` on a `versioned` aggregate and nothing else
    // (`isVersionedUpdate`).  A client that preconditioned every operation would
    // change .NET's behaviour — it reads If-Match in request-context middleware,
    // so the header would guard writes the other four leave unguarded.
    const files = await generateSystemFiles(
      withPlurals(
        model("react").replace(
          "        body: string\n",
          "        body: string\n        operation touch() { title := title }\n",
        ),
      ),
    );
    const mod = [...files].find(([p]) => /src\/api\/doc\.ts$/.test(p))![1];
    expect(mod).toMatch(/\/touch`, input, headers\);\s*\}\);/);
    expect(mod).toMatch(SENDS.react!.call);
  }, 90_000);

  // React's draft builds the header itself, so its modules import no helper.
  it.each(
    Object.keys(SENDS).filter((f) => f !== "react"),
  )("%s: the emitted client EXPORTS the helper its api modules import", async (framework) => {
    // SvelteKit renders its OWN copy of the shared client
    // (`sveltekit/api-client.hbs`), so a helper added to `api/api-client.hbs`
    // alone leaves its modules importing a symbol the client does not export.
    // Asserting the CALL SITE (above) cannot catch that: the defect is the seam
    // between two files, so the assertion spans it — per frontend, because
    // which template a host renders is exactly the fact that varies.
    const files = await generateSystemFiles(withPlurals(model(framework)));
    const importers = [...files].filter(([, t]) =>
      /import \{[^}]*\bifMatch\b[^}]*\} from "\.\/client"/.test(t),
    );
    expect(
      importers.map(([p]) => p),
      `${framework}: nothing imports ifMatch`,
    ).not.toEqual([]);
    const client = [...files].find(([p]) => /(^|\/)client\.ts$/.test(p));
    expect(client, `${framework}: no client module emitted`).toBeDefined();
    expect(
      client![1],
      `${framework}: ${importers.length} module(s) import ifMatch but the emitted ` +
        `client does not export it — this host renders a DIFFERENT api-client template`,
    ).toMatch(/export const ifMatch\b/);
    // The `headers` parameter the call site passes has to exist too: an
    // exported helper whose value nothing accepts is the same defect one
    // argument along (`Expected 2 arguments, but got 3`).
    expect(client![1], `${framework}: api.post takes no headers argument`).toMatch(
      /post: \(path: string, body: unknown, headers\?: Record<string, string>\)/,
    );
  }, 90_000);

  it("the entity-tag is quoted, and the helper ships with the shared client", async () => {
    // An unquoted `If-Match: 3` is not an entity-tag, and java parses the quoted
    // form precisely because this is what the client sends — the two halves have
    // to agree on one spelling.
    const files = await generateSystemFiles(withPlurals(model("vue")));
    const client = [...files].find(([p]) => /src\/api\/client\.ts$/.test(p))![1];
    // `ifMatch` lives in the shared client whole.  React ships it only where a page
    // calls it: its saves quote the version in `platform/draft.ts`.
    expect(client).toMatch(/export const ifMatch = \(/);
    expect(client, "the entity-tag must be QUOTED (RFC 9110 §8.8.3)").toMatch(
      /\{ "If-Match": `"\$\{version\}"` \}/,
    );
  }, 90_000);
});
