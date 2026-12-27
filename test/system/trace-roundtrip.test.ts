import { describe, expect, it } from "vitest";
import { annotateTrace, LineIndex } from "../../src/trace/annotate.js";
import type { SourceMap, WireRegion } from "../../src/trace/resolve.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { asRoot } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// Round trip for `ddd trace` over a REAL `debug/sourcemap.json` — reuses the
// generate-a-system-with-{sourcemap:true} fixture pattern from
// test/system/sourcemap.test.ts (that suite proves the artifact is
// well-formed; this one proves the CLI-facing consumer — frame parsing +
// path/region/chain resolution — actually lands on the right construct for
// each backend's native crash-log dialect).
// ---------------------------------------------------------------------------

const HEAD = `
system SourceMapDemo {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        customerName: string
        operation confirm() { }
      }
    }
  }

  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  api SalesApi has routes(of: Sales)
`;

type Backend = "node" | "dotnet" | "python" | "java" | "elixir";

/** The one backend deployable hosting `Orders`, per platform.  A context
 *  belongs to exactly one deployable, so each backend's crash-log dialect is
 *  traced over its own generation of the same model. */
const DEPLOYABLE: Record<Backend, string> = {
  // …and a React app on it, whose pages a macro writes.
  node: `deployable honoApi { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 3000 }
  ui SalesUi has pages(of: [SalesApi]), home { }
  deployable web { platform: web design: shadcn targets: honoApi ui: SalesUi { SalesApi: honoApi } port: 3001 }`,
  dotnet:
    "deployable dotnetApi { platform: dotnet contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }",
  python:
    "deployable pythonApi { platform: python contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8000 }",
  java: "deployable javaApi { platform: java contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8081 }",
  elixir:
    "deployable phoenixApi { platform: elixir design: coreComponents contexts: [Orders] dataSources: [ordersState] port: 4000 serves: SalesApi }",
};

const sourceOn = (platform: Backend): string => asRoot(`${HEAD}\n  ${DEPLOYABLE[platform]}\n}\n`);

/** Generate the model on `platform` and return its sourcemap plus a reader
 *  that answers every `.ddd` path with that variant's text — the parsed
 *  in-memory document's URI (`/1.ddd`-shaped) isn't a real file on disk. */
async function mapOn(platform: Backend): Promise<{ map: SourceMap; read: () => string }> {
  const source = sourceOn(platform);
  const files = await generateSystemFiles(source, { sourcemap: true });
  return { map: JSON.parse(files.get("debug/sourcemap.json")!) as SourceMap, read: () => source };
}

// Every variant shares HEAD, so offsets and lines inside it are the same in each.
const SOURCE = asRoot(HEAD);

// The line `aggregate Order {` lands on, 1-based — every backend's
// source-kind region for `Order` chains back to this declaration.
const AGGREGATE_LINE = SOURCE.split("\n").findIndex((l) => l.includes("aggregate Order {")) + 1;

/** Find the (first, sorted-for-determinism) region under `prefix` whose
 *  origin is the given kind and whose path passes `pathFilter` (used to
 *  pin down a file extension matching the frame format under test — a
 *  deployable can map several files to the same construct, e.g. the
 *  domain file *and* the repository file both carry `Orders.Order`).
 *  For `"source"`, additionally requires the origin span's own text to
 *  cover the aggregate declaration itself (not e.g. the repository's). */
function findRegion(
  map: SourceMap,
  prefix: string,
  kind: "source" | "macro",
  pathFilter: (path: string) => boolean = () => true,
): { path: string; region: WireRegion } | undefined {
  for (const path of Object.keys(map.files).sort()) {
    if (!path.startsWith(prefix) || !pathFilter(path)) continue;
    const region = map.files[path]!.find((r) => {
      if (r.origin.kind !== kind) return false;
      if (kind !== "source") return true;
      const [start, end] = (r.origin as { span: [number, number] }).span;
      return SOURCE.slice(start, end).includes("aggregate Order {");
    });
    if (region) return { path, region };
  }
  return undefined;
}

/** A line comfortably inside `[start, end]` — `start + 1` unless the
 *  region is a single line, which no fixture region here actually is. */
function lineInside(region: WireRegion): number {
  const [start, end] = region.target;
  return Math.min(start + 1, end);
}

describe("ddd trace over a generated system's debug/sourcemap.json", () => {
  it.each([
    {
      platform: "node",
      slug: "hono_api",
      ext: ".ts",
      frame: (path: string, line: number) => `    at OrderDomain.rename (${path}:${line}:3)`,
    },
    {
      platform: "dotnet",
      slug: "dotnet_api",
      ext: ".cs",
      frame: (path: string, line: number) =>
        `   at Orders.OrderService.Confirm() in ${path}:line ${line}`,
    },
    {
      platform: "python",
      slug: "python_api",
      ext: ".py",
      frame: (path: string, line: number) => `  File "${path}", line ${line}, in confirm`,
    },
    {
      platform: "elixir",
      slug: "phoenix_api",
      ext: ".ex",
      frame: (path: string, line: number) =>
        `(phoenix_api 0.1.0) ${path}:${line}: PhoenixApi.Orders.Order.confirm/2`,
    },
  ] as const)("$platform: a native-format frame into a source-kind region names Orders.Order and resolves the .ddd declaration line", async ({
    platform,
    slug,
    ext,
    frame,
  }) => {
    const { map, read } = await mapOn(platform);

    const found = findRegion(map, `${slug}/`, "source", (p) => p.endsWith(ext));
    expect(found, `no source-kind Order region found under ${slug}/*${ext}`).toBeDefined();
    const { path, region } = found!;
    const line = lineInside(region);

    const log = frame(path, line);
    const annotated = annotateTrace(log, map, read);

    expect(annotated).toContain("Orders.Order");
    expect(annotated).toMatch(new RegExp(`:${AGGREGATE_LINE}\\)$`));
  });

  it("java: an FQN-carrying frame into a source-kind region resolves the same way (path derived from the FQN, not the log's own path)", async () => {
    const { map, read } = await mapOn("java");

    const found = findRegion(map, "java_api/", "source", (p) => p.endsWith(".java"));
    expect(found, "no source-kind Order region found under java_api/*.java").toBeDefined();
    const { path, region } = found!;
    const line = lineInside(region);

    // Derive the FQN from the actual mapped path instead of hardcoding the
    // layout's package-naming scheme (context packages, base package
    // derivation, ...) — robust to those changing independently.
    const marker = "src/main/java/";
    const idx = path.indexOf(marker);
    expect(idx, `expected a src/main/java/ path, got ${path}`).toBeGreaterThanOrEqual(0);
    const classPath = path.slice(idx + marker.length);
    const file = classPath.split("/").pop()!;
    const fqn = `${classPath.replace(/\.java$/, "").replace(/\//g, ".")}.confirm`;

    const log = `\tat ${fqn}(${file}:${line})`;
    const annotated = annotateTrace(log, map, read);

    expect(annotated).toContain("Orders.Order");
    expect(annotated).toMatch(new RegExp(`:${AGGREGATE_LINE}\\)$`));
  });

  it("a frame into a page a macro wrote is marked [macro pages]", async () => {
    const { map, read } = await mapOn("node");

    const found = findRegion(map, "web/", "macro", (p) => p.endsWith("list.tsx"));
    expect(found, "no macro-kind region found under web/*.tsx").toBeDefined();
    const { path, region } = found!;
    expect(region.origin.kind).toBe("macro");
    const line = lineInside(region);

    const log = `    at OrderList (${path}:${line}:3)`;
    const annotated = annotateTrace(log, map, read);

    expect(annotated).toContain("[macro pages]");
    // The macro call site resolves to a real .ddd line too (the `ui
    // SalesUi has pages(…)` declaration), not just a bare marker.
    const callLine = new LineIndex(sourceOn("node")).lineOf(
      region.origin.kind === "macro" ? region.origin.call.span[0] : -1,
    );
    expect(annotated).toMatch(new RegExp(`:${callLine}\\)$`));
  });

  it("an unmatched frame (unknown file) passes through unchanged", async () => {
    const { map, read } = await mapOn("node");

    const log = "    at /nowhere/does-not-exist.ts:10:3";
    expect(annotateTrace(log, map, read)).toBe(log);
  });
});
