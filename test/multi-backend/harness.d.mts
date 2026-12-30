// Types for the plain-JS `harness.mjs` — only what the booted leg calls.

export interface Failure {
  readonly name: string;
  readonly error: string;
}
export interface Stack {
  readonly service: string;
  readonly base: string;
  compose(args: string): string;
  build(): number;
  up(): Promise<void>;
  down(): void;
  diagnostics(): string;
  sql(statement: string): string;
}
/** One recorded step: an answer (status, cache status, normalised body) or
 *  the stored cache entry's key and fingerprint. */
export type Observation = { readonly step: string } & Record<string, unknown>;
export interface ScriptResult {
  readonly wire: Observation[];
  readonly failures: { database: Failure[]; cache: Failure[] };
  readonly cells: { database: number; cache: number };
}
export function composeFacts(composeText: string, service: string): { port: number; database: string };
export function makeStack(opts: { project: string; out: string; service: string }): Stack;
export function waitUp(stack: Stack, timeoutMs: number): Promise<void>;
export function runScript(stack: Stack, opts?: { expectEtag?: boolean }): Promise<ScriptResult>;
export function compareWire(
  key: string,
  golden: readonly Observation[],
  observed: readonly Observation[],
): Failure[];
export function normaliseBody(value: unknown, key?: string): unknown;
export function jsonDiff(a: unknown, b: unknown, path?: string): string[];
