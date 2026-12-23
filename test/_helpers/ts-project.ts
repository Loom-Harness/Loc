// A scratch project for a rendered module nothing emits: written beside the
// files a generated project gives it, checked by strict `tsc`, then imported
// and called.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export interface TsProject {
  write(rel: string, text: string): void;
  /** What `tsc` prints for `files` and what they reach; "" when they compile. */
  tsc(...files: string[]): string;
  // biome-ignore lint/suspicious/noExplicitAny: a module only the test knows
  load(rel: string): Promise<any>;
  remove(): void;
}

/** A project over this repo's `node_modules`, with the node kit's
 *  `platform/wire.ts` in it. */
export function tsProject(name: string): TsProject {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `loom-${name}-`));
  fs.symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "dir");
  const write = (rel: string, text: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  };
  write("platform/wire.ts", fs.readFileSync("kit/node/platform/wire.ts", "utf8"));
  // The id module's generator, a dependency only the generated project has.
  write("uuidv7.d.ts", 'declare module "uuidv7" {\n  export function uuidv7(): string;\n}\n');
  return {
    write,
    tsc: (...files) => {
      write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
            esModuleInterop: true,
            skipLibCheck: true,
            noEmit: true,
            erasableSyntaxOnly: true,
            types: [],
          },
          files: ["uuidv7.d.ts", ...files],
        }),
      );
      try {
        execFileSync("npx", ["tsc", "-p", path.join(dir, "tsconfig.json")], { encoding: "utf8" });
        return "";
      } catch (err) {
        return (err as { stdout: string }).stdout;
      }
    },
    load: (rel) => import(/* @vite-ignore */ pathToFileURL(path.join(dir, rel)).href),
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
