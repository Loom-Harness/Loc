import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { asRoot } from "../_helpers/versioned.js";
import {
  assertExternUserModulesUnchanged,
  externUserModules,
  externUserPathSource,
  seedExternUserModules,
} from "./support/extern-user-path.js";
import { installGeneratedProject } from "./support/npm-install.js";

// ---------------------------------------------------------------------------
// Extern-component end-to-end gate (Tier 1).  Proves the escape hatch's
// whole point: the generated `<Name>.props.ts` is a REAL typed contract
// against the domain wire shape, so a hand-written component that reads
// the wrong field fails `tsc` — and a correct one compiles.
//
// Flow (mirrors generated-react-build.test.ts): generate a system with
// an `extern` component, npm-install the React project once, then run
// `tsc --noEmit` twice:
//   1. with a CORRECT hand-written widget (reads `order.customerId`) →
//      must type-check;
//   2. with a MISMATCHED widget (reads a field that isn't on the wire
//      DTO) → must fail, with the error naming the bad field.
//
// Opt-in like the sibling React-build suite — gated on LOOM_REACT_BUILD=1
// (network + a real npm install).  Skipped in the default `npm test`.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const ENABLED = process.env.LOOM_REACT_BUILD === "1";

const SOURCE = `
system Demo {
  subdomain M { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent { customerId: string status: string }
  } }
  ui WebApp {
    component OrderCard(order: Order, caption: string) extern from "widgets/order-card"
    page Home { route: "/" body: Heading { "home" } }
  }
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [Sales], serves: MApi, dataSources: [salesState], port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
}
`;

/** A correct hand-written widget: imports the generated props type and
 *  reads a field that exists on the wire DTO (`customerId`). */
const GOOD_WIDGET = `import type { OrderCardProps } from "../components/_extern/OrderCard.props";

export default function OrderCard({ order, caption }: OrderCardProps) {
  return (
    <div data-testid="order-card">
      {caption}: {order.customerId} ({order.status})
    </div>
  );
}
`;

/** Same widget reading a field that is NOT on \`OrderResponse\` — must
 *  be a type error, proving the props contract bites. */
const BAD_WIDGET = `import type { OrderCardProps } from "../components/_extern/OrderCard.props";

export default function OrderCard({ order, caption }: OrderCardProps) {
  // \`order.totalAmount\` does not exist on the Order wire shape.
  return <div>{caption}: {order.totalAmount}</div>;
}
`;

const ACTION_SOURCE = `
system Demo {
  subdomain M { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent { customerId: string }
  } }
  ui WebApp {
    component QtyInput(onQty: action(int)) extern from "widgets/qty-input"
    component QtyPick(onQty: action(int), onFlag: action(bool), onPrice: action(money), qty: int, price: money) {
      body: Stack {
        Button { "qty", onClick: onQty(qty) },
        Button { "flag", onClick: onFlag(true) },
        Button { "price", onClick: onPrice(price) }
      }
    }
    page Home { route: "/" body: Heading { "home" } }
  }
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [Sales], serves: MApi, dataSources: [salesState], port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
}
`;

const QTY_WIDGET = `import type { QtyInputProps } from "../components/_extern/QtyInput.props";

export default function QtyInput({ onQty }: QtyInputProps) {
  return <button onClick={() => onQty(3)}>three</button>;
}
`;

describe.skipIf(!ENABLED)("extern component end-to-end (LOOM_REACT_BUILD)", () => {
  it("a correct hand-written component type-checks; a field-mismatch one fails tsc", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-extern-tsc-"));
    try {
      const dddPath = path.join(outDir, "demo.ddd");
      fs.writeFileSync(dddPath, asRoot(withPlurals(SOURCE)));
      execSync(
        `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
        {
          stdio: "inherit",
          cwd: repoRoot,
        },
      );
      const projectDir = path.join(outDir, "web");
      expect(fs.existsSync(projectDir), `expected React project at ${projectDir}`).toBe(true);

      // Loom emitted the shim + props but NOT the user's module — that's
      // the user-owned file.  We drop it in at the `from` path.
      const widgetPath = path.join(projectDir, "src", "widgets", "order-card.tsx");
      fs.mkdirSync(path.dirname(widgetPath), { recursive: true });
      fs.writeFileSync(widgetPath, GOOD_WIDGET);

      installGeneratedProject(projectDir, { timeout: 240_000 });

      // 1. Correct widget → tsc clean.
      execSync(`npx tsc --noEmit`, { cwd: projectDir, stdio: "inherit", timeout: 90_000 });

      // 2. Swap in the mismatched widget → tsc MUST fail, and the error
      //    must name the bad field (the contract bit).
      fs.writeFileSync(widgetPath, BAD_WIDGET);
      let stderr = "";
      let failed = false;
      try {
        execSync(`npx tsc --noEmit`, { cwd: projectDir, stdio: "pipe", timeout: 90_000 });
      } catch (e) {
        failed = true;
        const err = e as { stdout?: Buffer; stderr?: Buffer };
        stderr = `${err.stdout?.toString() ?? ""}${err.stderr?.toString() ?? ""}`;
      }
      expect(failed, "tsc should fail on the field-mismatch widget").toBe(true);
      expect(stderr).toMatch(/totalAmount/);
    } finally {
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }, 420_000);

  // A callback takes its declared argument type, in a walked component and in
  // the extern component's props (the `shadcn` pack renders the call).
  it("an action(int) / action(bool) / action(money) callback type-checks", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-action-arg-"));
    try {
      const dddPath = path.join(outDir, "demo.ddd");
      fs.writeFileSync(dddPath, withPlurals(ACTION_SOURCE));
      execSync(
        `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
        { stdio: "inherit", cwd: repoRoot },
      );
      const projectDir = path.join(outDir, "web");
      const widgetPath = path.join(projectDir, "src", "widgets", "qty-input.tsx");
      fs.mkdirSync(path.dirname(widgetPath), { recursive: true });
      fs.writeFileSync(widgetPath, QTY_WIDGET);
      installGeneratedProject(projectDir, { timeout: 240_000 });
      expect(() =>
        execSync(`npx tsc --noEmit`, { cwd: projectDir, stdio: "inherit", timeout: 90_000 }),
      ).not.toThrow();
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 420_000);

  // Page and store shapes that must type-check on the reference pair, built from
  // exactly what `ddd scaffold` then `ddd generate system` write: the extern
  // function's module is the scaffolded one (`fixtures/react-build/`).
  it("a scaffolded app with cross-store actions and a URL store type-checks", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-page-names-"));
    try {
      const dddPath = path.join(here, "fixtures", "react-build", "page-and-store-names.ddd");
      execSync(
        `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
        { stdio: "inherit", cwd: repoRoot },
      );
      const projectDir = path.join(outDir, "web_app");
      installGeneratedProject(projectDir, { timeout: 240_000 });
      expect(() =>
        execSync(`npm run build`, { cwd: projectDir, stdio: "inherit", timeout: 180_000 }),
      ).not.toThrow();
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 420_000);

  // The documented user paths: the hand-written `src/components/RiskBadge.tsx`
  // and `src/lib/fmt.ts` exist BEFORE `ddd generate system` writes into the
  // same out dir, survive it byte-identical, and the `_extern/` shims build
  // against them (`support/extern-user-path.ts`).
  it("the user's modules at ./components/<Name> and ./lib/<fn> survive generate and build", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-extern-user-path-"));
    try {
      const dddPath = path.join(outDir, "demo.ddd");
      fs.writeFileSync(dddPath, asRoot(withPlurals(externUserPathSource("react"))));
      const projectDir = path.join(outDir, "web");
      const hashes = seedExternUserModules(projectDir, externUserModules("react"));
      execSync(
        `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
        { stdio: "inherit", cwd: repoRoot },
      );
      assertExternUserModulesUnchanged(projectDir, hashes);
      installGeneratedProject(projectDir, { timeout: 240_000 });
      execSync(`npx tsc --noEmit`, { cwd: projectDir, stdio: "inherit", timeout: 90_000 });
      execSync(`npx vite build`, { cwd: projectDir, stdio: "inherit", timeout: 180_000 });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 420_000);
});
