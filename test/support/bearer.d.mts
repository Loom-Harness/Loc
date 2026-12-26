import type { FakeOidc, FakeOidcOptions } from "./fakes/oidc.mjs";

export const ISSUER_KEY_ENV: string;
export function startTestIssuer(opts?: Partial<FakeOidcOptions>): Promise<FakeOidc>;
export function signToken(payload: Record<string, unknown>): string;
export function tokenPayload(
  claims: Record<string, unknown>,
  paths?: Record<string, string>,
): Record<string, unknown>;
export function bearer(claims: Record<string, unknown>, paths?: Record<string, string>): string;
