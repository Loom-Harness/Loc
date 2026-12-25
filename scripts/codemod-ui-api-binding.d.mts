export function dropApiParams(text: string, opts?: { fragments?: boolean }): string;
export function bindUiApis(text: string): string;
export function wrapFilledTemplates(
  text: string,
  file: string,
  ts: typeof import("typescript"),
): string;
