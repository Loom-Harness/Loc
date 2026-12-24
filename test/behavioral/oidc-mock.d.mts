export function startMockIssuer(): Promise<{
  token: string;
  unauthorizedToken: string;
  idToken: string;
  stop(): Promise<void>;
}>;
