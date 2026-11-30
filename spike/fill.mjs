import { readFileSync, writeFileSync } from "node:fs";
import { applyFrontend } from "../test/behavioral/frontend-fixture.mjs";
const [src, target, out] = process.argv.slice(2);
writeFileSync(out, applyFrontend(readFileSync(src, "utf8"), target));
