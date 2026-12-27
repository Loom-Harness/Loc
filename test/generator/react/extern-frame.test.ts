// `frame: extern from "<path>"` — a frame written by hand, on React with the
// shadcn pack.  Loom owns the props contract and a wrapper that supplies
// session, locale and path; the author owns the module at the `from` path,
// scaffolded once (`ddd scaffold`) and required before `generate system`.
//
// The route wiring and the props contract are claims about emitted source that
// no tier boots (the composed build of a hand-written frame is the
// `tsc --noEmit` leg of the extern-frame build check), so these are string
// assertions on the generated tree.

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { generateSystemResult } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { asRoot } from "../../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "..", "..", "bin", "cli.js");

const source = (opts: { uiFrame?: string } = {}): string =>
  bindUiApis(`
system Shop {
  subdomain Catalog { context Items has handlers { aggregate Item has crud { name: string } } }
  api ShopApi has routes(of: Catalog)
  ui Web {
    ${opts.uiFrame ?? 'frame: Frame { banner: { start: Text { "Shop" } } }'}
    page Home { route: "/"  title: "Home"  body: Text { "Home" } }
    area Field {
      frame: extern from "./frames/BottomTabs"
      page Today { route: "/field"  title: "Today"  body: Text { "Today" } }
    }
  }
  storage loomDb { type: postgres }
  resource itemsState { for: Items, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [Items], dataSources: [itemsState], serves: ShopApi, port: 3000 }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}`);

describe("frame: extern from — React", () => {
  it("routes an area's pages through a layout that renders the wrapper around the page", async () => {
    const { files, hatches } = await generateSystemResult(source());
    const app = files.get("web/src/App.tsx")!;
    expect(app).toContain('import { FieldExternFrame } from "./frames/_extern/FieldExternFrame";');
    expect(app).toMatch(
      /function FieldFrameLayout\(\) \{\s+return \(\s+<FieldExternFrame>\s+<AppErrorBoundary>\s+<React\.Suspense fallback=\{<RouteLoading \/>\}>\s+<Outlet \/>/,
    );
    expect(app).toContain("<Route element={<FieldFrameLayout />}>");

    const wrapper = files.get("web/src/frames/_extern/FieldExternFrame.tsx")!;
    expect(wrapper).toContain('import UserFrame from "../../frames/BottomTabs";');
    expect(wrapper).toContain("<UserFrame session={null} locale={locale} path={pathname}>");

    const props = files.get("web/src/frames/_extern/frame.props.ts")!;
    expect(props).toContain("export interface FrameProps {");
    expect(props).toContain("children: ReactNode;");
    expect(props).toContain("session: null;");
    expect(props).toContain("locale: string;");
    expect(props).toContain("path: string;");

    // The author's module is a hatch, never a generated file.
    expect([...hatches.keys()]).toEqual(["web/src/frames/BottomTabs.tsx"]);
    expect(files.has("web/src/frames/BottomTabs.tsx")).toBe(false);
    expect(hatches.get("web/src/frames/BottomTabs.tsx")!.stub).toContain(
      'import type { FrameProps } from "@/frames/_extern/frame.props";',
    );
  });

  it("an extern frame on the ui replaces the default shell", async () => {
    const { files } = await generateSystemResult(
      source({ uiFrame: 'frame: extern from "./shell/Shell"' }),
    );
    const app = files.get("web/src/App.tsx")!;
    expect(app).toMatch(/function AppShellLayout\(\) \{\s+return \(\s+<AppShellExternFrame>/);
    expect(app).not.toContain("useIsActive");
    expect(files.has("web/src/frames/_extern/AppShellExternFrame.tsx")).toBe(true);
  });

  it("types the session on an auth: ui deployable and reads it from the session hook", async () => {
    const src = source()
      .replace("serves: ShopApi, port: 3000", "serves: ShopApi, port: 3000, auth: required")
      .replace("deployable web {", "deployable web { auth: ui,")
      .replace(
        "api ShopApi has routes(of: Catalog)",
        "user { id: string }\n  auth { provider: keycloak  enforcement: opt }\n  api ShopApi has routes(of: Catalog)",
      );
    const { files } = await generateSystemResult(src);
    const wrapper = files.get("web/src/frames/_extern/FieldExternFrame.tsx");
    if (!wrapper) throw new Error("no wrapper emitted");
    expect(wrapper).toContain('import { useSession } from "../../auth/AuthGate";');
    expect(wrapper).toContain("session={session}");
    const props = files.get("web/src/frames/_extern/frame.props.ts")!;
    expect(props).toContain("session: FrameSession | null;");
  });

  it("nests a sub-area's subframe inside the extern frame's layout route", async () => {
    const src = source().replace(
      'page Today { route: "/field"  title: "Today"  body: Text { "Today" } }',
      `page Today { route: "/field"  title: "Today"  body: Text { "Today" } }
      area Deep {
        subframe: Subframe { top: Text { "Deep" } }
        page Inner { route: "/field/deep"  title: "Inner"  body: Text { "Inner" } }
      }`,
    );
    const { files } = await generateSystemResult(src);
    const app = files.get("web/src/App.tsx")!;
    expect(app).toContain("function FieldFrameLayout()");
    expect(app).toContain("function FieldDeepSubframeLayout()");
    const outer = app.indexOf("<Route element={<FieldFrameLayout />}>");
    const inner = app.indexOf("<Route element={<FieldDeepSubframeLayout />}>");
    expect(outer).toBeGreaterThan(-1);
    expect(inner).toBeGreaterThan(outer);
    expect(app).toMatch(
      /<Route element=\{<FieldFrameLayout \/>\}>[\s\S]*?<Route element=\{<FieldDeepSubframeLayout \/>\}>\s+<Route path="\/field\/deep"[^\n]*\n\s+<\/Route>\s+<\/Route>/,
    );
  });
});

describe("frame: extern from — validation and lowering", () => {
  it("parses and validates on a ui and on an area", async () => {
    const { diagnostics } = await parseString(source(), { validate: true });
    expect(lspCodes(diagnostics).filter((c) => c.startsWith("loom.frame-"))).toEqual([]);
  });
  it("refuses a page's layout: whatever the frame", async () => {
    const src = source().replace('page Home { route: "/"', 'page Home { route: "/"  layout: none');
    const { diagnostics } = await parseString(src, { validate: true });
    expect(lspCodes(diagnostics)).toContain("loom.removed-layout");
  });
});

describe("frame: extern from — scaffold and generate", () => {
  // 12 to 30 s on a runner, by what runs beside it.
  it("generate refuses while the module is missing; scaffold writes it once", {
    timeout: 120_000,
  }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extern-frame-"));
    const ddd = path.join(tmp, "main.ddd");
    fs.writeFileSync(ddd, asRoot(source()));
    const out = path.join(tmp, "out");
    const run = (args: string[]) => {
      try {
        return {
          status: 0,
          stdout: execSync(`node ${cli} ${args.join(" ")}`, { stdio: "pipe", encoding: "utf8" }),
          stderr: "",
        };
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string; status?: number };
        return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
      }
    };
    const refused = run(["generate", "system", ddd, "-o", out]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("  web/src/frames/BottomTabs.tsx");
    expect(fs.existsSync(out)).toBe(false);

    expect(run(["scaffold", ddd, "-o", out]).status).toBe(0);
    const file = path.join(out, "web/src/frames/BottomTabs.tsx");
    expect(fs.readFileSync(file, "utf8")).toContain("export default function Frame");
    expect(run(["generate", "system", ddd, "-o", out]).status).toBe(0);

    fs.writeFileSync(file, "// mine\n");
    expect(run(["scaffold", ddd, "-o", out]).stdout).toContain("already present: 1");
    expect(run(["generate", "system", ddd, "-o", out]).status).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe("// mine\n");
    fs.rmSync(tmp, { recursive: true });
  });
});
