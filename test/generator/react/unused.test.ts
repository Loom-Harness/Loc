// What a React project ships is what its pages use: `dropUnused` leaves out the
// rest.  Absence, which no booted tier observes; that the generated apps hold
// nothing unused is the corpus census's (test/system/emission-sink-corpus-gate.ts).
import { describe, expect, it } from "vitest";
import { R } from "../../../src/generator/react/react-symbols.js";
import { withoutUnread } from "../../../src/generator/react/unread.js";
import { dropPackages, dropUnused } from "../../../src/generator/react/unused.js";
import { EmissionSink } from "../../../src/util/emission-sink.js";
import { REACT_KEPT, unusedEmission, unusedIn } from "../../_helpers/unused-emission.js";

const APP = {
  "index.html": '<script type="module" src="/src/main.tsx"></script>\n',
  "package.json": '{ "dependencies": { "tw-animate-css": "1.4.0" } }',
  "src/index.css": '@import "tw-animate-css";\n',
  "src/main.tsx": 'import "./lib/long";\nimport App from "./App";\nrender(<App />);\n',
  "src/App.tsx":
    'const Home = lazy(() => import("./pages/home"));\n\nexport default function App() {\n  return <Home />;\n}\n',
  "src/pages/home.tsx":
    'import { useOrderList } from "../api/order";\n\nexport default function Home() {\n  return useOrderList();\n}\n',
  "src/lib/long.ts": "BigInt.prototype.toJSON = String;\n",
  "src/api/client.ts": "export const api = {};\n",
};

const ORDER = `// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { api, ifMatch } from "./client";

const row = z.object({});

/** Every order, a page at a time. */
export function useOrderList() {
  return useQuery({ url: \`\${api}/orders\`, row });
}

/** Every order, for a picker. */
export function useOrderOptions() {
  return allOf(ifMatch(1));
}

function allOf(x: unknown) {
  return x;
}
`;

const pruned = (more: Record<string, string>, kept?: ReadonlySet<string>) => {
  const out = new EmissionSink(
    "test",
    Object.entries({ ...APP, "src/api/order.ts": ORDER, ...more }),
  );
  dropUnused(out, kept);
  return out;
};

describe("a React project", () => {
  it("drops a hook no page uses, its comment, what only it reads and the imports it needed", () => {
    expect(pruned({}).get("src/api/order.ts")).toBe(`// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { api } from "./client";

const row = z.object({});

/** Every order, a page at a time. */
export function useOrderList() {
  return useQuery({ url: \`\${api}/orders\`, row });
}
`);
  });

  it("drops a module nothing imports and one only it imports, and keeps one that runs", () => {
    const out = pruned({
      "src/lib/spare.ts": 'import { more } from "./more";\nexport const spare = more;\n',
      "src/lib/more.ts": "export const more = 1;\n",
      "src/components/ui/tabs.tsx": "export const Tabs = 1;\n",
      "src/theme.ts": "export const themeTokens = {};\n",
    });
    expect([...out.keys()]).toEqual([...Object.keys(APP), "src/api/order.ts"]);
  });

  it("passes on only the names someone takes, with the imports they need", () => {
    const out = pruned({
      "src/pages/home.tsx": 'import { SHIPPED } from "../i18n";\n\nexport default () => SHIPPED;\n',
      "src/i18n.ts":
        'import {\n  COOKIE,\n  SHIPPED,\n} from "./i18n.params";\n\nexport type { Locale } from "./i18n.params";\nexport { COOKIE, SHIPPED };\n',
      "src/i18n.params.ts":
        "export type Locale = string;\nexport const COOKIE = 1;\nexport const SHIPPED = 2;\n",
    });
    expect(out.get("src/i18n.ts")).toBe(
      'import { SHIPPED } from "./i18n.params";\n\nexport { SHIPPED };\n',
    );
    expect(out.get("src/i18n.params.ts")).toBe("export const SHIPPED = 2;\n");
  });

  it("keeps a file only index.html loads", () => {
    const page = {
      "index.html": '<script type="module" src="/src/lib/highlight.ts"></script>\n',
      "src/lib/highlight.ts": 'import { run } from "./run";\nrun();\n',
      "src/lib/run.ts": "export const run = String;\n",
    };
    const out = pruned(page);
    for (const [path, text] of Object.entries(page)) expect(out.get(path)).toBe(text);
  });

  it.each([
    'import * as kit from "../lib/kit";',
    'export * from "../lib/kit";',
    'export * as kit from "../lib/kit";',
    'const kit = import("../lib/kit");',
    'type Kit = typeof import("../lib/kit");',
  ])("keeps a module taken whole, and what it passes on: %s", (line) => {
    const kit = {
      "src/lib/kit.ts": 'export { b } from "./b";\nexport const a = 1;\n',
      "src/lib/b.ts": "export const b = 1;\n",
    };
    const out = pruned({ ...kit, "src/pages/other.tsx": `${line}\n` });
    for (const [path, text] of Object.entries(kit)) expect(out.get(path)).toBe(text);
  });

  it("keeps a type only a page object of the browser tests names", () => {
    const types = "export type CreateNote = string;\nexport type UpdateNote = string;\n";
    const out = pruned({
      "src/api/note.ts": types,
      "e2e/pages/note.ts": 'import type { CreateNote } from "../../src/api/note";\n',
    });
    expect(out.get("src/api/note.ts")).toBe("export type CreateNote = string;\n");
  });

  it("keeps what the model declares, the contract of a hand-written module and an author's own pack", () => {
    const more = {
      "src/stores/cart.ts": "export const useCart = 1;\n",
      "src/components/_extern/Badge.props.ts": "export interface BadgeProps {}\n",
      "src/lib/utils.ts": "export const cn = 1;\nexport const cx = 2;\n",
    };
    const out = pruned(more, new Set(["src/lib/utils.ts"]));
    for (const [path, text] of Object.entries(more)) expect(out.get(path)).toBe(text);
  });
});

describe("the packages of a React project", () => {
  it("are those a file names, in an import, a stylesheet or a config, and the tools", () => {
    const manifest = (dependencies: object) =>
      `${JSON.stringify({ name: "web", dependencies, devDependencies: { vite: "8" } }, null, 2)}\n`;
    const out = new EmissionSink("test", [
      [
        "package.json",
        manifest({ zod: "4", dayjs: "1", "@radix-ui/react-tabs": "1", tw: "4", p: "1" }),
      ],
      ["src/main.tsx", 'import { z } from "zod";\n'],
      ["src/index.css", '@import "tw/theme";\n'],
      ["vite.config.ts", 'import p from "p";\n'],
      ["tsconfig.json", '{ "types": ["dayjs"] }'],
    ]);
    dropPackages(out);
    expect(out.get("package.json")).toBe(manifest({ zod: "4", tw: "4", p: "1" }));
  });
});

describe("the locals of a page", () => {
  const page = (body: string) => `export default function Desk() {
  const navigate = ${R.useVisitNavigate}();
  const currentUser = ${R.useSession}().user as Record<string, any>;
  const [seed, setSeed] = ${R.useState}<string>(currentUser.email);
  const total = useMemo(() => seed.length, [seed]);
${body}
}`;

  it("leave out the hooks and setters nothing reads, and keep what the model declares", () => {
    expect(withoutUnread(page("  return <p>{seed}</p>;"))).toBe(
      page("  return <p>{seed}</p>;")
        .replace(/ {2}const navigate.*\n/, "")
        .replace("[seed, setSeed]", "[seed]"),
    );
    const used = page("  return <b onClick={() => (setSeed(''), navigate('/'))}>{seed}</b>;");
    expect(withoutUnread(used)).toBe(used);
  });

  it("keep the call whose answer nothing reads", () => {
    const send = "    const result = await draft.send(values);";
    expect(withoutUnread(send)).toBe("    await draft.send(values);");
    expect(withoutUnread(`${send}\n    show(result);`)).toBe(`${send}\n    show(result);`);
  });
});

describe("the census of unused code", () => {
  const react = (more: Record<string, string>) =>
    unusedEmission(
      new Map(
        Object.entries({ ...Object.fromEntries(pruned({})), ...more }).map(([p, t]) => [
          `web/${p}`,
          t,
        ]),
      ),
    );
  const node = (more: Record<string, string>) =>
    unusedEmission(
      new Map(
        Object.entries({
          "package.json": '{ "scripts": { "dev": "tsx host/index.ts" } }',
          "host/index.ts": 'import { log } from "../platform/log";\nlog;\n',
          "platform/log.ts": "export const log = 1;\n",
          ...more,
        }).map(([p, t]) => [`api/${p}`, t]),
      ),
    );

  it("finds nothing in an app that uses what it ships", () => {
    expect(react({})).toEqual({ node: 0, react: 1, unused: [] });
    expect(node({})).toEqual({ node: 1, react: 0, unused: [] });
  });

  it("names a planted hook, a planted helper file and a planted node module", () => {
    expect(react({ "src/api/order.ts": ORDER }).unused).toEqual([
      "web/src/api/order.ts useOrderOptions",
      "web/src/api/order.ts allOf",
    ]);
    expect(react({ "src/lib/spare.ts": "export const spare = 1;\n" }).unused).toEqual([
      "web/src/lib/spare.ts",
    ]);
    expect(node({ "platform/spare.ts": "export const spare = 1;\n" }).unused).toEqual([
      "api/platform/spare.ts",
    ]);
    const log = "export const log = 1;\nexport const spare = 2;\n";
    expect(node({ "platform/log.ts": log }).unused).toEqual(["api/platform/log.ts spare"]);
  });

  it("names a package no file imports, unless a hand-written file may", () => {
    const manifest = {
      "package.json": '{ "dependencies": { "tw-animate-css": "1", "dayjs": "1" } }',
    };
    expect(react(manifest).unused).toEqual(["web/package.json dayjs"]);
    expect(react({ ...manifest, "src/widget.tsx": "// This file is yours\n" }).unused).toEqual([]);
  });

  it("takes a library file whole, and names one no page imports", () => {
    const tabs = {
      "src/components/ui/tabs.tsx": "export const Tabs = 1;\nexport const Tab = 2;\n",
    };
    const page = 'import { Tabs } from "@/components/ui/tabs";\n\nexport default () => Tabs;\n';
    expect(react(tabs).unused).toEqual(["web/src/components/ui/tabs.tsx"]);
    const found = react({ ...tabs, "src/pages/home.tsx": page }).unused;
    expect(found.filter((n) => n.includes("/ui/"))).toEqual([]);
  });

  it("each reason to keep a module covers its own kind of file and no hook or helper", () => {
    const files = [
      "src/components/StatusPill.tsx",
      "src/stores/cart.ts",
      "src/lib/_extern/initials.ts",
      "src/components/ui/tabs.tsx",
      "src/api/order.ts",
      "src/lib/form-text.ts",
      "src/i18n.ts",
    ];
    const keptBy = (f: string) => Object.values(REACT_KEPT).filter((k) => k.test(f)).length;
    expect(files.map(keptBy)).toEqual([1, 1, 1, 0, 0, 0, 0]);
  });

  it("reads a name through a namespace, a re-export and an import in a type", () => {
    const files = new Map(
      Object.entries({
        "main.ts": 'import * as kit from "./kit";\nlet x: import("./types").X;\nkit.a();\n',
        "kit.ts": 'export { a } from "./a";\n',
        "a.ts": "export const a = () => b;\nconst b = 1;\nconst c = 1;\n",
        "types.ts": "export type X = 1;\n",
      }),
    );
    expect(unusedIn(files, (f) => f === "main.ts")).toEqual({ files: [], names: ["a.ts c"] });
  });
});
