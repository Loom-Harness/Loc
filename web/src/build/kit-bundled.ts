// Browser variant of `src/generator/_kit/loader-fs.ts`: every kit source is
// inlined at bundle time with Vite's raw glob, so generation runs in the
// worker with no fs.

const sources = import.meta.glob<string>("../../../kit/**/*.{ts,tsx}", {
  eager: true,
  query: "?raw",
  import: "default",
});

export function readKitSource(target: string, projectPath: string): string {
  const key = `../../../kit/${target}/${projectPath}`;
  const text = sources[key];
  if (text === undefined) throw new Error(`kit source not bundled: kit/${target}/${projectPath}`);
  return text;
}
