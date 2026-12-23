export const RENAMED: readonly RegExp[];
export function renamesFor(
  expected: string | RegExp,
  received: string,
): Map<string, string> | undefined;
export function respellAt(
  source: string,
  line: number,
  names: ReadonlyMap<string, string>,
): string | undefined;
export default class RespellReporter {
  onTestRunEnd(modules: unknown): void;
}
