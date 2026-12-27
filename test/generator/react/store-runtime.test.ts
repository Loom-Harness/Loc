// The emitted store modules of a React app, EXECUTED: transpiled and run with a
// stand-in for zustand's `create` (the toolchain does not depend on zustand).
// A store action that calls an action or reads a field, of its own store or
// another's, reaches that store.

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `
system Demo {
  subdomain S { context C { } }
  ui Web {
    store Log { state { last: int = 0 } action note(n: int) { last := n } }
    store Desk {
      state { word: string = "", got: int = 7 }
      action set(w: string) { word := w }
      action other() { Log.note(1) }
      action own() { set("k") }
      action both() {
        let seen = Log.last
        got += seen
        own()
        Log.note(got)
      }
    }
    page P { route: "/p" body: Heading { "x" } }
  }
  deployable api { platform: node, contexts: [C], port: 3000, serves: none }
  deployable web { platform: web design: shadcn, targets: api, ui: Web, port: 3001 }
}`;

type Hook = { getState(): Record<string, unknown> };

/** Call the action `name` of a store. */
const act = (hook: Hook, name: string, ...args: unknown[]): void => {
  (hook.getState()[name] as (...a: unknown[]) => void)(...args);
};

function create(init?: unknown): unknown {
  if (init === undefined) return create;
  let state: Record<string, unknown>;
  const listeners: ((s: unknown) => void)[] = [];
  const set = (patch: unknown): void => {
    const next = typeof patch === "function" ? patch(state) : patch;
    state = { ...state, ...(next as Record<string, unknown>) };
    for (const l of listeners) l(state);
  };
  state = (init as (s: typeof set, g: () => unknown) => Record<string, unknown>)(set, () => state);
  return Object.assign(() => state, {
    getState: () => state,
    setState: set,
    subscribe: (l: (s: unknown) => void) => listeners.push(l),
  });
}

/** The store modules of the generated project, loaded on demand at `address`. */
async function stores(address: { search: string }) {
  const files = await generateSystemFiles(SOURCE);
  vi.stubGlobal("window", {
    location: {
      pathname: "/p",
      get search() {
        return address.search;
      },
    },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => {
        address.search = url.startsWith("?") ? url : "";
      },
    },
    addEventListener: () => {},
  });
  const loaded = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    let exports = loaded.get(name);
    if (exports) return exports;
    const source = files.get(`web/src/stores/${name}.ts`);
    if (source === undefined) throw new Error(`no store module ${name}`);
    const js = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    exports = {};
    loaded.set(name, exports);
    new Function("exports", "require", js)(exports, (id: string) =>
      id === "zustand" ? { create } : load(id.replace(/^\.\//, "")),
    );
    return exports;
  };
  return {
    desk: () => load("desk").useDesk as Hook,
    log: () => load("log").useLog as Hook,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("React store modules, executed", () => {
  it("an action reaches another store's action, its own, and another store's field", async () => {
    const s = await stores({ search: "" });
    act(s.desk(), "other");
    expect(s.log().getState().last).toBe(1);
    act(s.desk(), "own");
    expect(s.desk().getState().word).toBe("k");
    act(s.desk(), "set", "");
    act(s.desk(), "both");
    expect(s.desk().getState()).toMatchObject({ got: 8, word: "k" });
    expect(s.log().getState().last).toBe(8);
  });
});
