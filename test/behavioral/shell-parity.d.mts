export const LANDMARK_ROLES: string[];
export const SHELL_TARGETS: string[];
export type Waiver =
  | { target: string; kind: "landmark-diff"; observed: string; issue: string; expires: string; reason: string }
  | { target: string; kind: "cannot-produce"; issue: string; expires: string; reason: string };
export const WAIVERS: Waiver[];
export function normalizeAriaSnapshot(yaml: string): string;
export function judgeShell(
  target: string,
  actual: string | null,
  golden: string,
  today: string,
  waivers?: Waiver[],
): { ok: true; note: string } | { ok: false; problem: string };
export const SHOWCASE: string;
export function heexShowcase(source: string): string;
