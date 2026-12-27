import { Alert, Box, Button, Code, Group, NativeSelect, SegmentedControl, Stack, Switch, Text, Textarea } from "@mantine/core";
import { useEffect, useState } from "react";
import type { OidcSetup } from "../backend/oidc-personas";
import type { LayoutCtx, OidcState } from "./ctx";
import { trackedCtx } from "./ctx-store";

interface Props {
  ctx: LayoutCtx;
}

// The Auth tab — which identity requests to the booted backend carry (the
// API console and the preview alike; see `authHeaders`).
//
// A backend that signs its callers in boots its generated verifier against the
// infra worker's identity provider: pick a persona of the generated dev realm,
// edit its claims if you like, and mint a real signed token.  The verifier
// checks its signature, issuer, audience and expiry like a deployed one, so a
// `requires` gate flips 200 ↔ 403 with the claims.
function AuthConfigPanelView({ ctx }: Props): JSX.Element {
  const { oidc } = ctx;
  return (
    <Box p="md" style={{ overflow: "auto", height: "100%" }}>
      {oidc.setup ? (
        <OidcPersonas ctx={ctx} setup={oidc.setup} oidc={oidc} />
      ) : (
        <Text size="sm" c="dimmed" data-testid="auth-none">
          Boot a system with an <Code>auth</Code> block to sign in as one of its personas.
        </Text>
      )}
    </Box>
  );
}

function OidcPersonas({ ctx, setup, oidc }: { ctx: LayoutCtx; setup: OidcSetup; oidc: OidcState }): JSX.Element {
  const [persona, setPersona] = useState(oidc.token?.persona ?? setup.personas[0]?.username ?? "");
  const claimsOf = (name: string): string =>
    JSON.stringify(setup.personas.find((p) => p.username === name)?.claims ?? {}, null, 2);
  const [claimsJson, setClaimsJson] = useState(() => claimsOf(persona));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A re-boot can bring a different realm: start from its first persona.
  useEffect(() => {
    if (!setup.personas.some((p) => p.username === persona)) {
      const first = setup.personas[0]?.username ?? "";
      setPersona(first);
      setClaimsJson(claimsOf(first));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setup]);
  const realm = setup.realms[0];

  const mint = async (): Promise<void> => {
    setError(null);
    let claims: unknown;
    try {
      claims = JSON.parse(claimsJson);
    } catch {
      setError("Claims must be valid JSON.");
      return;
    }
    if (claims === null || typeof claims !== "object" || Array.isArray(claims)) {
      setError('Claims must be a JSON object, e.g. { "tenantId": "…" }.');
      return;
    }
    setBusy(true);
    try {
      await ctx.mintOidcToken(persona, claims as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        The backend runs its generated OIDC verifier against the playground's identity provider at{" "}
        <Code>{realm?.issuer}</Code> (audience <Code>{realm?.audience}</Code>). Personas are the users of the
        generated dev realm, <Code>keycloak/realm.json</Code>.
      </Text>
      {setup.personas.length === 0 ? (
        <Alert color="yellow" variant="light">
          The generated realm has no users to sign in as.
        </Alert>
      ) : (
        <>
          <NativeSelect
            label="Persona"
            data={setup.personas.map((p) => p.username)}
            value={persona}
            onChange={(e) => {
              setPersona(e.currentTarget.value);
              setClaimsJson(claimsOf(e.currentTarget.value));
            }}
            data-testid="auth-persona"
          />
          <Textarea
            label="Token claims (JSON)"
            description="What the realm's mappers put in this persona's access token. Edit to try another tenant or permission set."
            autosize
            minRows={4}
            maxRows={16}
            spellCheck={false}
            styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)" } }}
            value={claimsJson}
            onChange={(e) => setClaimsJson(e.currentTarget.value)}
            data-testid="auth-persona-claims"
          />
          <Group gap="xs">
            <Button size="xs" onClick={() => void mint()} loading={busy} data-testid="auth-mint">
              Mint token
            </Button>
            {oidc.token && (
              <Button size="xs" variant="default" onClick={ctx.clearOidcToken} data-testid="auth-token-clear">
                Stop sending
              </Button>
            )}
          </Group>
        </>
      )}
      {error && (
        <Alert color="red" variant="light" data-testid="auth-mint-error">
          {error}
        </Alert>
      )}
      {oidc.token ? (
        <Stack gap={4} data-testid="auth-token">
          <Text size="xs">
            Sending <Code>Authorization: Bearer …</Code> as <b>{oidc.token.persona}</b>, valid until{" "}
            {new Date(oidc.token.expiresAt).toLocaleTimeString()}.
          </Text>
          <Code block style={{ fontSize: 11 }}>
            {JSON.stringify(oidc.token.claims, null, 2)}
          </Code>
        </Stack>
      ) : (
        <Text size="xs" c="dimmed" data-testid="auth-no-token">
          No token yet — requests carry none, so an <Code>auth: required</Code> route answers 401.
        </Text>
      )}
    </Stack>
  );
}

export const AuthConfigPanel = trackedCtx("AuthConfigPanel", AuthConfigPanelView);
