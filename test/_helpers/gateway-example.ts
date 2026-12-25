import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** `web/src/examples/multi-frontend-system.ddd` with a gateway over its back
 *  office and its operations console. */
export function gatewayExample(): string {
  const model = readFileSync(
    fileURLToPath(new URL("../../web/src/examples/multi-frontend-system.ddd", import.meta.url)),
    "utf8",
  );
  const end = model.indexOf("\n}\n\nlanguage Domain");
  if (end < 0) throw new Error("the example's system no longer ends before `language Domain`");
  // Each gathered ui lists the gateway's apps on a page of its own.
  const system = ["Backoffice", "Ops"].reduce(
    (text, ui) => {
      const at = text.indexOf("{", text.indexOf(`ui ${ui} `)) + 1;
      return `${text.slice(0, at)}
    page Launcher { route: "/apps" title: "Apps" body: Stack { Apps {} } }${text.slice(at)}`;
    },
    model.slice(0, end),
  );
  return `${system}
  deployable site {
    platform: gateway
    port: 8080
    gathers: [ backoffice at "/", ops at "/ops" ]
    apps {
      app backoffice label "Back office"
      app ops label "Operations"
    }
  }${model.slice(end)}`;
}

/** Write a generated tree below `root`, for a suite that builds and boots it. */
export function writeGenerated(root: string, files: ReadonlyMap<string, string>): void {
  for (const [path, content] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
