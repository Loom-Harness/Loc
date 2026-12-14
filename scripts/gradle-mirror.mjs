// Docker builds of an emitted Java deployable resolve Gradle plugins and
// dependencies inside the image build, where the host's ~/.gradle/init.d does
// not reach.  The emitted Dockerfile already copies `certs/` to
// /tmp/extra-certs/ and runs `gradle --no-daemon`; this adapts a generated
// tree's Dockerfiles at test time — the init script travels in `certs/` and each
// gradle call gets `-I` — so the Central mirror applies without changing what the
// generator emits.  Inert unless LOOM_E2E_GRADLE_INIT names the init script
// (CI sets it through .github/actions/gradle-mirror).

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const MIRROR_FILE = "mirror.init.gradle.kts";
const FLAG = `-I /tmp/extra-certs/${MIRROR_FILE}`;

/** Rewrite one Dockerfile's text; returns the same text when it has nothing to adapt. */
export function adaptDockerfile(text) {
  if (text.includes(FLAG)) return text;
  return text.replaceAll("gradle --no-daemon", `gradle --no-daemon ${FLAG}`);
}

/**
 * Adapt every `Dockerfile` at `dir` or one level below it (a generated system
 * tree holds one per deployable).  Returns the directories adapted.
 */
export function applyGradleMirror(dir, env = process.env) {
  const init = env.LOOM_E2E_GRADLE_INIT;
  if (!init || !existsSync(dir)) return [];
  const candidates = [
    dir,
    ...readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name)),
  ];
  const done = [];
  for (const d of candidates) {
    const dockerfile = join(d, "Dockerfile");
    if (!existsSync(dockerfile)) continue;
    const text = readFileSync(dockerfile, "utf8");
    const next = adaptDockerfile(text);
    if (next === text) continue;
    mkdirSync(join(d, "certs"), { recursive: true });
    copyFileSync(init, join(d, "certs", MIRROR_FILE));
    writeFileSync(dockerfile, next);
    done.push(d);
  }
  return done;
}
