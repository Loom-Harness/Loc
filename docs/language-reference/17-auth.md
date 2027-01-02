# 17. Authentication & authorization

Identity and access for a Loom system, in one place: the system-scope `user` claim shape, the `auth { … }` OIDC config that generates a real verifier, the per-subdomain `permissions` catalogue (with `implies` grant hierarchy), the `requires` gate (HTTP 403), named `policy` functions, the `policy { … }` block (the own-tenant `local` floor and its `deny` carve-outs), `mask unless` field redaction, the magic `currentUser`, and `sensitive(...)` tagging. Reach for this chapter when a request must be checked against *who the caller is* — distinct from `precondition`, which checks *what state the aggregate is in* (403 vs 422). Loom owns no auth runtime: declaring this surface generates the typed principal, the middleware, the verifier, the gates and the query filters; the IdP owns credentials, MFA and consent.

> **Grammar:** `UserBlock` / `UserField` / `UserFieldName`, `AuthBlock`, `OidcConfig`, `AuthConfigValue`, `ClaimsMap` / `ClaimEntry`, `Enforcement`, `AuthMode`, `PermissionsBlock` / `PermissionDecl`, `PolicyDecl` / `PolicyReadRule` / `PolicyVerb` / `ReadLevel`, `RequiresStmt`, `RequiresProp`, `SensitivityClause`, `Property`'s `mask unless`, `TenancyBlock` · **Validators:** `loom.auth-without-user`, `loom.auth-no-user-block`, `loom.duplicate-auth-block`, `loom.duplicate-user-block`, `loom.user-duplicate-field`, `loom.auth-unknown-provider`, `loom.auth-missing-issuer`, `loom.auth-missing-client-id`, `loom.auth-unknown-claim-field`, `loom.duplicate-permission`, `loom.unknown-permission`, `loom.permission-implies-self`, `loom.permission-implies-unknown`, `loom.policy-*`, `loom.field-mask-*`, `loom.currentuser-not-in-request-scope`, `loom.default-deny-ungated`, `loom.audit-history-ungated`, `loom.policy-read-gate-not-current-user`, `loom.projection-gate-not-current-user`, `loom.workflow-gate-not-current-user`, `loom.workflow-currentuser-find`, `loom.guard-principal-without-auth`, `loom.stamp-principal-without-auth`, `loom.current-user-needs-auth-ui`, `loom.auth-ui-misplaced`, `loom.deployable-clause-misplaced`, `loom.auth-ui-missing`, `loom.auth-ui-target-open`, `loom.auth-ui-unsupported-framework` · **Docs:** [`../auth.md`](../auth.md), [`../tenancy.md`](../tenancy.md)

All five backends emit auth files. The middleware, verifier seam, `requires`→403 mapping, `permissions.<name>` lowering, the `policy { … }` rules and `mask unless` redaction are structurally identical across them — the divergence is host-language syntax and, for Elixir, the topology (a plug plus context-function guards rather than route-level throws). The frontends consume only the session probe; the `auth: ui` page gate is covered in [UI pages](15-ui-pages-structure.md) and [`../auth.md`](../auth.md#ui-gate--page--requires-expr-).

The single example below threads every feature in this chapter; each section excerpts the lines it produces.

```ddd
system Helpdesk {
  roles { agent }
  user { id: string  role: string  permissions: string[]  tenantId: Organization id }
  auth {
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: "helpdesk-web"  clientSecret: env("OIDC_CLIENT_SECRET")  scopes: ["openid", "profile"] }
    enforcement: opt
    claims: { permissions: "resource_access.helpdesk.roles" }
  }

  subdomain Support {
    tenancy using Organization
    permissions {
      ticketsRead,
      ticketsClose implies ticketsRead,
      ticketsAdmin implies [ticketsClose, ticketsReassign],
      ticketsReassign,
      salaryUnmask
    }
    sensitivity { pii }

    context Support has handlers {
      enum TicketStatus { Open, Pending, Closed }

      policy IsAgent(): bool = currentUser.role == agent
      policy CanClose(prio: int): bool =
        currentUser.permissions.contains(permissions.ticketsClose) and prio < 10

      aggregate Ticket is tenantOwned, optimisticallyConcurrent has crud {
        subject: string
        internal ssn: string? sensitive(pii)
        salary: int mask unless currentUser.permissions.contains(permissions.salaryUnmask)
        status: TicketStatus
        assignee: string
        priority: int

        operation close() requires IsAgent() or CanClose(priority) {
          precondition status != Closed
          status := Closed
        }
        operation reassign(to: string) requires currentUser.permissions.contains(permissions.ticketsReassign) {
          assignee := to
        }
      }
      aggregate Secret is tenantOwned, optimisticallyConcurrent has crud { code: string }
      aggregate Plan is optimisticallyConcurrent, has crud { name: string }
      aggregate Organization is optimisticallyConcurrent, has crud { name: string }

      criterion TicketsMine of Ticket = assignee == currentUser.id
      criterion TicketsOpen of Ticket = status == Open

      policy {
        allow local on Ticket
        deny on Secret
        read Ticket requires currentUser.role == agent
        write Organization requires IsAgent()   // founding a tenant is gated
      }
    }
  }

  storage primary { type: postgres }
  resource supportState { for: Support, kind: state, use: primary }
  api SupportApi has routes(of: Support)

  deployable apiNode { platform: node contexts: [Support] resources: [supportState] serves: SupportApi port: 3000 auth: required tenant: user.tenantId }
  // … one deployable per backend in the real fixture
}
```

## `user` — the principal claim shape

`user { field: Type … }` at **system scope** declares the strongly-typed claim record the verifier decodes per request. Exactly one per system (`loom.duplicate-user-block`); a repeated field is `loom.user-duplicate-field`. `id` and `permissions` are admissible field names (the grammar's `UserFieldName` re-admits them, plus `migration`). Every `currentUser.<field>` reference type-checks against this block.

```ddd
user { id: string  role: string  permissions: string[]  tenantId: Org id }
```

The declared fields are the *claims*, and in a tenant system they are the whole principal: the tenancy claim is the caller's home tenant. Beside them the principal carries only the reactor members `isSystem` / `causedBy` (see [Reactors](#reactors--the-system-principal-currentuserissystem)).

::: tabs backend
== node
```ts
// auth/user-types.ts
export interface UserClaims {
  id: string;
  role: string;
  permissions: string[];
  tenantId: Ids.OrganizationId;
}
export interface User extends UserClaims {
  isSystem?: boolean;
  causedBy?: string | null;
}
```
== dotnet
```csharp
// Auth/User.cs
public sealed record User(string Id, string Role, List<string> Permissions, string TenantId)
{
    public bool IsSystem { get; init; }
    public string? CausedBy { get; init; }
    // …
}
```
== java
```java
// auth/User.java
public record User(String id, String role, List<String> permissions, String tenantId, boolean isSystem, String causedBy) { /* … */ }
```
== python
```python
# app/platform/auth/user.py
@dataclass(frozen=True)
class User:
    id: str
    role: str
    permissions: list[str]
    tenant_id: str
    is_system: bool = False
    caused_by: str | None = None
```
== elixir
```elixir
# lib/<app>_web/platform/auth.ex — the principal is a plain map built from the claims
defp build_user(claims) do
  %{
    id: get_claim(claims, "sub"),
    role: get_claim(claims, "role"),
    permissions: get_claim(claims, "resource_access.helpdesk.roles") || [],
    tenant_id: get_claim(claims, "tenantId")
  }
end
```
::: end

> Data visibility is flat, and no tenant carries a path. A system that reads the operating scope (every `tenantOwned` floor does) also gets the server-side member `operatingTenant` — see [`currentTenant`](02-systems-and-topology.md#currenttenant--the-operating-scope). In a system with a `tenancy using` block no claim may take that name (`loom.user-reserved-field`); without tenancy it is an ordinary claim name.

## `auth: required` — per-deployable middleware + verifier seam

The `user` block declares the shape; `auth: required` on a **deployable** opts it into the decode middleware. Without it the deployable stays open. With it but no `user` block, `loom.auth-no-user-block` fires (the sibling `loom.auth-without-user` is the *auth-block-without-user* case). The middleware decodes the token via the verifier hook, stashes the principal on the request context, and 401s on failure. A shared bypass list (`/health`, `/ready`, `/openapi.json`, `/swagger`, the OIDC handshake paths) keeps framework endpoints anonymous so smoke tests and the OpenAPI parity check work without tokens. Every backend decides on the path its router dispatches — percent-decoded, path parameters stripped, dot segments resolved — and a bypass prefix matches only its canonical spelling, so `/%61pi/docs`, `/api;x/docs` or `/%68ealth` are gated like `/api/docs`.

`AuthMode` is a two-value union: `required` (backend — decode + enforce) and `ui` (frontend — the client-side session guard). `auth: ui` on a backend deployable is `loom.auth-ui-misplaced` (it replaced the older `auth-ui-on-backend` code); pointing it at a target that is not `auth: required` is `loom.auth-ui-target-open`; a frontend whose target is `auth: required` and which declares no `auth: ui` gets no sign-in, and is warned as `loom.auth-ui-missing`; a framework outside `react`/`vue`/`svelte`/`angular`/`feliz`/`flutter` is `loom.auth-ui-unsupported-framework`.

::: tabs backend
== node
```ts
// platform/auth/middleware.ts — mounted in host/app.ts as app.use("*", authMiddleware)
export const authMiddleware = createMiddleware<{ Variables: { currentUser: User } }>(async (c, next) => {
  const path = c.req.path; // the path the router dispatched on (percent-decoded)
  if (path === new URL(c.req.url).pathname) // a bypass matches only its canonical spelling
    for (const prefix of BYPASS_PREFIXES) if (path.startsWith(prefix)) { await next(); return; }
  if (!routeMatched(c)) { await next(); return; } // the router's own match: no route → 404/405
  // … verifyUserOrThrow(c.req.raw) → 401 on failure, then c.set("currentUser", user)
});
```
The verifier is a registry (`platform/auth/verifier.ts`: `registerUserVerifier(fn)` / `verifyUserOrThrow(req)`); `host/boot.ts` fills it with the generated OIDC verifier. Below the route the caller stands on the `work` a body runs on (`platform/work.ts`): a repository opened on it scopes its reads and stamps its rows for that caller.
== dotnet
```csharp
// Auth/UserMiddleware.cs — UseMiddleware<UserMiddleware>() between UseSwagger() and MapControllers()
User? user;
try { user = await verifier.VerifyAsync(ctx, ctx.RequestAborted); }
catch { ctx.Response.StatusCode = 401; return; }
if (user is null) { ctx.Response.StatusCode = 401; return; }
if (RequestContext.Current is { } rc) rc.CurrentUser = user;
```
`Program.cs` registers exactly one `IUserVerifier`, the generated `OidcUserVerifier`, plus `ICurrentUserAccessor` + `IHttpContextAccessor`.
== java
```java
// auth/UserFilter.java — a servlet filter deciding on getServletPath() + getPathInfo()
// (the container-normalised dispatch path), gating any request whose raw URI reads
// differently to Spring's per-segment matcher; auth/UserVerifier.java is the seam,
// auth/CurrentUserAccessor.java exposes the principal (statically) to services and mappers.
```
== python
```python
# app/host/auth_middleware.py — Starlette middleware; app/platform/auth/verifier.py is the seam.
# The principal also lands in a ContextVar (`current_user_var`); require_current_user() reads it
# from any layer, fail-closed.
```
== elixir
```elixir
# api_elixir_web/platform/auth.ex — a Plug in the :api pipeline (and a BrowserAuth plug + LiveAuth.on_mount for LiveViews)
if bypass_path?(conn.request_path), do: conn, else:
  case verify_token(extract_token(conn)) do
    {:ok, claims} -> assign(conn, :current_user, build_user(claims))
    _ -> send_unauthorized(conn)
  end
```
::: end

> Every backend registers its verifier on its own: the generated OIDC one. A system whose deployable says `auth: required` and that has no `auth` block is an error ([OIDC or no auth](#oidc-or-no-auth)).

## `auth { … }` — OIDC config

`auth { … }` is a system-scope sibling of `user`: the user block declares the claim *shape*, this declares *who issues* the token and how its claims map onto that shape. It generates a real verifier (filling the per-backend seam) plus the redirect handshake. At most one per system (`loom.duplicate-auth-block`), and only alongside a `user` block (`loom.auth-without-user`).

- `provider:` — `keycloak`, `auth0`, `okta`, `zitadel`, `entra`, `microsoft`, `cognito`, or `custom` for any other ([what to set at each](../auth.md#token-audience-aud)). **`auth { provider: keycloak }` is a whole block:** what it leaves out is read from `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_AUDIENCE`, and a server without the issuer or the audience stops at boot, naming the variable ([`../auth.md`](../auth.md#required-auth-settings-at-boot)). An unknown name is `loom.auth-unknown-provider`. `google` is `loom.auth-provider-unsupported`: its access tokens are opaque, so a server cannot check them. A block with no `provider:` writes its own `oidc { issuer, clientId }` (`loom.auth-missing-issuer`, `loom.auth-missing-client-id`).
- `oidc { issuer, clientId, clientSecret, audience, audienceClaim: "…", scopes: […] }` — each value but the claim's name and the scopes is a `"literal"` or `env("VAR")`, so secrets never land in source. Written beside a `provider:`, it needs only the values that differ.
  - **`audience:` is always checked.** The emitted verifier validates the signature (JWKS), the `issuer`, `exp` and the audience, so a token the same issuer minted for a different client is refused with 401. A block that names no `audience:` reads it from `OIDC_AUDIENCE`, and a server without it stops at boot. `OIDC_AUDIENCE` also overrides a declared value. It does not default to `clientId`: what a provider puts in an access token's `aud` is the provider's configuration. See [`../auth.md`](../auth.md#token-audience-aud).
  - **`audienceClaim: "client_id"`** names the access-token claim that carries the audience, for a provider that does not use `aud`; a name with a space, or an empty one, is `loom.auth-audience-claim-invalid`. `provider: cognito` sets it by itself. Only node checks it; a frozen backend refuses it (`loom.target-frozen-unsupported`).
- `enforcement: denyByDefault | opt` (default `denyByDefault` — an `auth` block that names no `enforcement:` is deny-by-default; write `enforcement: opt` for the opt-in posture — see [`requires`](#requires--the-authorization-gate-http-403)).
- `claims: { field: "dotted.claim.path" }` — maps an IdP claim path onto a `user` field; an unknown target field is `loom.auth-unknown-claim-field`. A field with no mapping reads the claim of its own name.
  - **A claim that is a list needs a list field.** Keycloak's `realm_access.roles` and `resource_access.<client>.roles`, and the standard `amr`, are always lists, so reading one into a field of a single value is refused (`loom.auth-claim-is-list`): declare it `string[]` and ask `.contains(…)`. Any other claim called `roles` or `groups` is a warning (`loom.auth-claim-may-be-list`), because a provider can be set up to send one value there.

```ddd
auth {
  provider: keycloak
  oidc { issuer: env("OIDC_ISSUER")  clientId: "helpdesk-web"  clientSecret: env("OIDC_CLIENT_SECRET")  scopes: ["openid", "profile"] }
  claims: { permissions: "resource_access.helpdesk.roles" }
}
```

The `claims:` map drives the verifier's claim projection — the dotted paths are read off the verified payload onto the principal:

::: tabs backend
== node
```ts
// auth/oidc.ts — validates signature (JWKS) + issuer, then projects claims
function toUser(payload: JWTPayload): UserClaims {
  return {
    id: claimAs(claim(payload, "sub"), "string") as string,
    role: claimAs(claim(payload, "role"), "string") as string,
    permissions: claimList(payload, "resource_access.helpdesk.roles", "string") as string[],
    tenantId: claimAs(claim(payload, "tenantId"), "uuid") as Ids.OrganizationId,
  };
}
```
JWKS is discovered lazily via `/.well-known/openid-configuration` and cached; `registerOidcVerifier()` wires it into the seam.
== dotnet
```csharp
// Auth/OidcUserVerifier.cs
return new User(
    Id: ClaimString(payload, "sub") ?? string.Empty,
    Role: ClaimString(payload, "role") ?? string.Empty,
    Permissions: ClaimStringList(payload, "resource_access.helpdesk.roles"),
    TenantId: ClaimString(payload, "tenantId") ?? string.Empty);
```
== elixir
```elixir
# api_elixir_web/platform/auth.ex
defp build_user(claims) do
  %{id: get_claim(claims, "sub"), role: get_claim(claims, "role"),
    permissions: get_claim(claims, "resource_access.helpdesk.roles") || [], tenant_id: get_claim(claims, "tenant_id")}
end
```
::: end

Handshake routes mount under `/api/auth` alongside the domain routes: `login`, `callback`, `logout`, `me` (the session probe the `auth: ui` guard reads) and `POST /api/auth/refresh` (silent renewal with refresh-token rotation). PKCE is unconditional. `generate system` also emits a `keycloak/realm.json` and a compose `keycloak` service as the local IdP — for every provider, hosted presets included ([`../auth.md`](../auth.md#local-dev-idp-bundled-keycloak)). Full route table, session depth and bypass list: [`../auth.md`](../auth.md#auth-routes).

### OIDC or no auth

A deployable signs its callers in with an identity provider, or it serves every caller. No backend has a development login: no header, switch or built-in identity lets a request in without a token. `auth: required` in a system with no `auth` block is `loom.auth-block-required`; its fixes add `auth { provider: keycloak }`, add it with `enforcement: opt`, or drop `auth: required`.

```ddd
// inside `system Desk { … }`
user { id: string  role: string  permissions: string[] }
auth { provider: keycloak }
deployable api { platform: node  contexts: [Tickets]  resources: [ticketState]  serves: DeskApi  port: 3000  auth: required }
```

```ts
// host/boot.ts (node): the one verifier
registerOidcVerifier();
baseLogger.info({ event: "auth_oidc_verifier_registered" });
```

Locally `docker compose up` brings a Keycloak with a demo realm, and `ddd test` and the playground sign their callers in with an identity provider of their own ([`../auth.md`](../auth.md#oidc-or-no-auth)).

### Native Flutter: a bearer token

A native Flutter client (Android, iOS) has no cookie jar, so it authenticates with `Authorization: Bearer`; Flutter web keeps the `session` cookie like the other frontends.

```dart
// lib/api_client.dart is the drop-in for package:http that carries the credential
import 'api_client.dart' as http;
```

## `permissions` — a typed catalogue with `implies`

`permissions { name, … }` lives at **subdomain** scope (a `Subdomain` member — it does not parse inside a `context`). Each name becomes a typed identifier `permissions.<name>`, usable in any expression resolving through the enclosing subdomain, and lowers to a **stable string literal** `<lowercase-subdomain>.<name>` — `permissions.ticketsClose` inside `subdomain Support` is `"support.ticketsClose"` on both sides of the wire. Backends never see a `Permission` type; the runtime is a `string[]` membership check. Multiple blocks in one subdomain merge; a duplicate is `loom.duplicate-permission`, an undeclared (or cross-subdomain) reference `loom.unknown-permission`.

A permission may declare that holding it transitively **grants** others. The single form omits the brackets, the multi form requires them:

```ddd
permissions {
  ticketsRead,
  ticketsClose implies ticketsRead,
  ticketsAdmin implies [ticketsClose, ticketsReassign],
  ticketsReassign
}
```

The transitive closure is precomputed at lowering (`impliedBy` on the permission IR); the runtime check stays flat membership. A `contains(permissions.X)` gate expands to an **OR over `X` plus every permission that transitively implies it**, so a caller holding `ticketsAdmin` satisfies a `ticketsReassign` gate without the token carrying it:

::: tabs backend
== node
```ts
// <api>/routes.ts — the gate written as `contains(permissions.ticketsReassign)`
if (!((currentUser.permissions).includes("support.ticketsReassign")
   || (currentUser.permissions).includes("support.ticketsAdmin")))
  throw new ForbiddenError("Forbidden: currentUser.permissions.contains(permissions.ticketsReassign)");
```
== python
```python
if not ("support.ticketsReassign" in current_user.permissions or "support.ticketsAdmin" in current_user.permissions):
    raise ForbiddenError("Forbidden: currentUser.permissions.contains(permissions.ticketsReassign)")
```
== elixir
```elixir
Enum.member?(current_user.permissions, "support.ticketsReassign") or
  Enum.member?(current_user.permissions, "support.ticketsAdmin")
```
::: end

`loom.permission-implies-self` rejects `a implies a`; `loom.permission-implies-unknown` rejects a target no `permissions { … }` block in the subdomain declares. A mutual cycle (`a implies b`, `b implies a`) is allowed — the closure computation is cycle-safe.

### Another subdomain's permission — `Sub.permissions.x`

Inside its own subdomain a permission is `permissions.x`; from a context of another subdomain it is written with that subdomain, `Ops.permissions.seePII`. It works wherever `permissions.x` does — a `requires` gate, a `mask unless`, a `policy` rule — and expands over the same `implies` closure. The segment after the head decides what is named: `Ops.X` is a declaration, `Ops.permissions.x` a permission, which is why a context may not be named `permissions`.

```ddd
subdomain Ops { permissions { admin implies [seePII, cancel]  seePII  cancel } }
subdomain Sales {
  context Customers {
    aggregate Customer has crud {
      email: string mask unless currentUser.permissions.contains(Ops.permissions.seePII)
      operation close() requires currentUser.permissions.contains(Ops.permissions.cancel) { … }
    }
  }
}
```
```ts
// node — d/<api>/routes.ts
if (!(((currentUser.permissions).includes("ops.cancel") || (currentUser.permissions).includes("ops.admin")))) throw new ForbiddenError(…);
```

> The expansion is a flat `or` chain spliced into the surrounding expression, so an implied `contains(...)` inside a larger `and` reads with `and`'s tighter binding. Parenthesise the gate yourself when the surrounding operator matters.

`.contains(x)` is an ordinary collection op (joining `count`/`sum`/`all`/`any`/`where`/`first`/`firstOrNull`) admissible on **any** array — it renders as the host's idiomatic membership test (`.includes` / `.Contains` / `in` / `Enum.member?`).

## `roles` — the role catalogue

`roles { name, … }` lives at **system** scope, one block per system (`loom.roles-duplicate-block`), beside `user { … }`. Each name is a role a principal's `role` claim may hold, and each is written **bare** wherever the role is named:

```ddd
system Acme {
  user { id: string  role: string  permissions: string[] }
  roles {
    admin grants [ordersCancel]
    clerk grants [ordersRead, Sales.permissions.ordersCancel]
    agent
  }
  subdomain Sales {
    permissions { ordersRead, ordersCancel }
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
      policy { read Order requires currentUser.role == clerk or currentUser.role == admin }
    }
  }
}
```

`grants [ … ]` lists the permissions the role carries: a bare name when exactly one subdomain declares it, `Sub.permissions.name` otherwise (`loom.role-grant-unknown`, `loom.role-grant-ambiguous`). A role is declared once (`loom.role-duplicate`).

A bare name resolves against the catalogues by where it stands. Beside `currentUser.role` (`==`, `!=`) and inside `currentUser.roles.contains(…)` it is a role of the system's `roles { }`; inside `currentUser.permissions.contains(…)` it is a permission of the enclosing subdomain's `permissions { }` (outside a subdomain, the one subdomain that declares the name; `Sub.permissions.name` names another subdomain's). A role lowers to the string of its name, a permission to `<lowercase-subdomain>.<name>`, so the wire and every backend's output are those strings. A local binding or enum value of the same name shadows the catalogue entry.

**Which permissions apply** (node; frozen targets refuse role grants). With a `membership` entry, a member of the operating tenant has their membership role and its grants, which replace the token's `permissions`; a caller admitted without a membership (registry rung) has no role and only the token's permissions. Without one, the token's `role` claim adds that role's grants to the token's permissions. `with currentTenant = x` reads the role for `x`. A role outside the catalogue grants nothing, and `GET /auth/me` reports the effective set.

A bare name followed directly by an empty `{ }` body reads as a builder call (`agent { }`), so a gate that ends in a role name before an empty body is parenthesised: `requires (currentUser.role == agent) { }`.

A name that no catalogue holds is `loom.role-unknown` / `loom.permission-unknown`. A string where a role or permission belongs — `currentUser.role == "clerk"`, `contains("ordersRead")` — is `loom.removed-string-role` / `loom.removed-string-permission`; the message names the bare spelling. A string outside `roles { }` that reaches a compare with the role another way, as the argument of a policy, function, operation or domain service, in a `let` or in a list (`policy Is(r: string): bool = currentUser.role == r`, called as `Is("boss")`), is `loom.role-unknown`.

## `requires` — the authorization gate (HTTP 403)

`requires <expr>` is a declarative authorization gate. Its `bool` expression may reference `currentUser`, `permissions.<name>`, parameters, `this.<field>`, named `policy` functions and criteria. Failure maps to **HTTP 403** — deliberately distinct from `precondition`'s **422**, so caller-authorization and aggregate-state-validity don't share an error class. The response never names the gate: `detail` is the constant `Forbidden` with `code: "problem.forbidden"`; the `Forbidden: <gate>` text in the generated `throw` goes to the server log only.

| Clause | HTTP | Failure means |
| --- | --- | --- |
| `requires` | 403 | The caller isn't authorized to invoke this. |
| `precondition` | 422 | The request/aggregate state is invalid for this operation. |

It is admissible in five positions, all of them **declaration headers** (a body `requires` is `loom.requires-in-body`, except after a binding in a handler or workflow body):

```ddd
operation close() requires IsAgent() or CanClose(priority) { … }   // header (post-load: sees `this` + params)
operation reassign(to: string) requires currentUser.permissions.contains(permissions.ticketsReassign) { … }
policy { read Ticket requires currentUser.role == agent }      // every read of Ticket (see below)
projection Backlog requires (currentUser.role == agent) { … }
workflow Fulfil requires (currentUser.role == ops) { create open(...) requires currentUser.role == ops { … } }
page Admin { requires currentUser.role == admin  … }            // client-side guard, see ch. 15
```

`DeadLetter`, `AuditEntry` and `AccessRecord` are built-in records with fixed names. You declare nothing and write only their gates, such as `policy { read AccessRecord requires currentUser.role == admin }`; each answers 403 until a `policy` line gates it.

The gate is **not domain logic and is not emitted into the aggregate**: the leading run of `requires` is hoisted out of the entity and evaluated by whatever calls it — the HTTP route, the Mediator/service handler, or the Phoenix context function. The domain method itself keeps its declared parameters and no injected principal.

::: tabs backend
== node
```ts
// <api>/routes.ts — post-load, pre-call; note the gate is here, not in <context>/ticket.ts
const currentUser = c.get("currentUser") as User;
const aggregate = await repo.getById(Ids.TicketId(id));
if (!(currentUser.role === "agent" || (currentUser.permissions).includes("support.ticketsClose")
   || (currentUser.permissions).includes("support.ticketsAdmin") && aggregate.priority < 10))
  throw new ForbiddenError("Forbidden: IsAgent() or CanClose(priority)");
aggregate.close();
```
```ts
// <context>/ticket.ts — the entity method carries the precondition only
public close(): void {
  if (!(this._status !== TicketStatus.Closed)) throw new DomainError("Business rule violated");
  this._status = TicketStatus.Closed;
  this._assertInvariants();
}
```
```ts
// platform/error-answers.ts — the shared catch
if (err instanceof ForbiddenError) return problem(403, "Forbidden", err.detail, "problem.forbidden");  // err.detail is "Forbidden"
if (err instanceof DomainError)    return problem(422, "Unprocessable Entity", err.message);
```
== dotnet
```csharp
// <Context>/Application/Tickets/Commands/CloseHandler.cs — the Mediator handler owns the gate
var aggregate = await _repo.GetByIdForWriteAsync(command.Id, cancellationToken) ?? throw new AggregateNotFoundException(…);
var currentUser = _currentUser.User;
if (!(currentUser.Role == "agent" || (currentUser.Permissions).Contains("support.ticketsClose")
   || (currentUser.Permissions).Contains("support.ticketsAdmin") && aggregate.Priority < 10))
    throw new ForbiddenException("Forbidden: IsAgent() or CanClose(priority)");
aggregate.Close();
```
An exception filter maps `ForbiddenException` → 403, `DomainException` → 422.
== java
```java
// tickets/application/TicketService.java
if (!(Objects.equals(currentUser.role(), "agent") || currentUser.permissions().contains("support.ticketsClose")
   || currentUser.permissions().contains("support.ticketsAdmin") && aggregate.priority() < 10))
    throw new ForbiddenException("Forbidden: IsAgent() or CanClose(priority)");
aggregate.close();
```
`ApiExceptionAdvice` maps `ForbiddenException` → 403 via `ProblemDetail`.
== python
```python
# app/<api>/<segment>.py
if not (current_user.role == "agent" or "support.ticketsClose" in current_user.permissions
        or "support.ticketsAdmin" in current_user.permissions and ticket.priority < 10):
    raise ForbiddenError("Forbidden: IsAgent() or CanClose(priority)")
ticket.close()
```
== elixir
```elixir
# lib/api_elixir/support.ex — the context function owns the gate; {:error, :forbidden} → 403
def close_ticket(%Ticket{} = record, params, current_user \\ nil) when is_map(params) do
  with :ok <- ensure(current_user.role == "agent" or Enum.member?(current_user.permissions, "support.ticketsClose")
                     or Enum.member?(current_user.permissions, "support.ticketsAdmin") and record.priority < 10,
                     {:forbidden, "Forbidden: IsAgent() or CanClose(priority)"}),
       :ok <- ensure(record.status != :Closed, {:precondition_failed, "Business rule violated"}) do
    # … perform the update
  end
end
```
::: end

**Read-side gates are `currentUser`-only.** An aggregate's policy read gate, a `projection`'s gate and a workflow's header gate all run *before* any row is loaded, so referencing an aggregate field is a compile error — `loom.policy-read-gate-not-current-user`, `loom.projection-gate-not-current-user`, `loom.workflow-gate-not-current-user` respectively (each names the offending reference and points at the alternative). The policy read gate (see [below](#read--who-may-read-an-aggregate)) emits an in-handler 403 at the top of every read route of its aggregate:

```ts
// <api>/routes.ts — GET /open, under `policy { read Ticket requires currentUser.role == agent }`
if (!(currentUser.role === "agent")) throw new ForbiddenError("Forbidden: find open");
const result = await repo.open();
```

**Default-deny.** `auth { enforcement: denyByDefault }` makes every client-reachable surface without a `requires` gate an error — `loom.default-deny-ungated`, raised separately for operations, creates, destroys, finds, projections, workflows, workflow-instance reads and command/query handlers, plus `loom.audit-history-ungated` for a change-audited aggregate's `GET /<agg>/{id}/history`. A handler passes without one when everything it calls and reads is protected where it is declared; the error names the first thing that is not ([the rule](../auth.md#a-handler-without-its-own-requires)). `requires true` is the explicit "intentionally public" escape. This is the **default** for an `auth { … }` block that writes no `enforcement:` (M-T3.1); an explicit `enforcement: opt` leaves ungated surfaces open, and a system with no `auth` block has no enforcement posture at all.

The two compiler-derived reads — the list `GET /api/<plural>` and the by-id `GET /api/<plural>/{id}` — are errors too when ungated (`loom.default-deny-list-ungated`, `loom.default-deny-by-id-ungated`), whose remedy is the policy line `read T requires <expr>` (`requires true` for public, `requires false` for closed); on a built-in aggregate (`AccessRecord`, `AuditEntry`), which is refused until a `policy` line gates it, they are warnings. One more surface is a **warning**, on one rule: an arm is an error only where the author can write a `requires` to satisfy it. An event-sourced `create` (`loom.default-deny-es-create-ungateable`) has one that is refused on the four backends that render its body into a domain `_init` where no principal is in scope (`loom.target-unsupported#lifecycle-guard-event-sourced`) — `elixir` hoists the gate to its context function and binds a principal, so there the gate is accepted and a missing one stays a hard error. Erroring there would make the model unbuildable with nothing the author could do — it made `denyByDefault` and `persistedAs: eventLog` mutually exclusive for any aggregate with a creation endpoint. Every warning names its remedy; see [`../auth.md`](../auth.md).

### Anonymous routes — `requires true`

On an `auth: required` deployable every route signs the caller in first, except a route whose only gate is `requires true`: that route answers an anonymous caller, with no principal. Its other routes still answer 401 without a token. A token that is presented there is verified, and one that does not verify answers 401; a caller who is no member of the tenant they name, or whose tenant is closed, counts as anonymous ([the table](../auth.md#routes-answered-without-sign-in)). So `currentUser` is null or the caller: a handler body tests it before it reads it (`currentUser != null ? currentUser.name : "Guest"`), and nothing else the route runs may read it: an operation body, a row filter on a row it reads, an `observe` block, a server-evaluated default, or a claim stamped into a required id (`loom.currentuser-not-in-request-scope`). A `mask unless` field is served redacted to an anonymous caller.

```ddd
policy {
  read Notice requires true                          // GET /api/notices, GET /api/notices/{id}: no sign-in
  write Notice requires currentUser.role == agent  // POST …: 401 without a token, 403 for a non-agent
}
```

An anonymous caller has no tenant, so in a tenant system such a route may not reach tenant-owned rows — its own aggregate's, any its body reads or writes, or any read or written by the handler of a record its body sends, in another context too (`loom.anonymous-route-tenant-data`). It may not start a workflow that keeps an instance either: an instance belongs to its starter's tenant. To take an anonymous request into a tenant, store it in a tenant-less aggregate and let a listener on its event bring it in ([how-do-i](../how-do-i.md)). A folded projection's rows are tenant-owned too, unless every event it folds belongs to no tenant: then its own route, and a projection over it, may be anonymous. The served OpenAPI document marks no security requirement on these routes. Rendered on `platform: node`; a frozen backend still signs the caller in on such a route (a known difference that fails closed: 401 for an anonymous caller).

#### Work a visitor may not do themselves

A public route often has to do what no visitor may do: a booking form creates a booking, while `create` and `confirm` stay closed to everyone but staff. Leave the operations gated, and let the public handler run them as a [service principal](#service-principals):

```ddd
roles { booker }
user Booker { role: booker }

operation confirm(amount: int) requires currentUser.role == booker { … }     // on Booking

commandHandler PlaceBooking(cmd: RequestBooking) requires true {
  with currentUser = Booker {
    let b = Booking.get(cmd.id)
    b.confirm(amount: cmd.amount)
  }
}
```

```ts
// node, desk/dispatch.ts (logging left out)
if (!(true)) throw new ForbiddenError("Forbidden: true");
await asPrincipal(work, { service: "Booker" }, { site: "Desk:671" }, async (work) => {
  const bookings = new BookingRepository(work);
  const b = await bookings.getById(cmd.id);
  const changedB = await confirmBooking(work, b, cmd.amount); // its gate asks Booker's role
  await bookings.save(changedB);
});
```

`POST /book` answers a caller without a token; `POST /bookings/{id}/confirm` still answers them 401, and a signed-in guest 403. A gate is judged for whoever makes the call: one inside the block, the read policy of what the block reads included, is checked for `Booker` where the block runs, and neither closes the route nor asks for sign-in. A read or a call outside the block is the visitor's, so its gate closes the route again. The tenant rule above holds for the block too.

**No principal, no gate.** A `requires` gate, a body that reads `currentUser` (or a principal-reading lifecycle stamp such as `is attributed`'s `createdBy := currentUser`) on a deployable without `auth: required` would emit an unbound identifier and fail to compile — so it is caught first: `loom.guard-principal-without-auth` / `loom.stamp-principal-without-auth`.

## Named `policy` functions

`policy <Name>(<params>): bool = <expr>` (or `{ <expr> }`) is a **context member**: a reusable, ambient boolean authorization predicate — the named twin of an inline `requires`. It sees `currentUser`, its own parameters, `permissions.<name>`, enum values and sibling policy functions; it has **no candidate row**, so pass row fields in as arguments. The parentheses are required even for zero parameters — that is what disambiguates the function form from the `policy { … }` block.

```ddd
policy IsAgent(): bool = currentUser.role == agent
policy CanClose(prio: int): bool = currentUser.permissions.contains(permissions.ticketsClose) and prio < 10

operation close() requires IsAgent() or CanClose(priority) { … }
```

A policy function is **context-local**: calling one from another bounded context — bare (`IsAdmin()`), qualified with its context (`Orders.IsAdmin()`), referenced without parentheses (`requires IsAdmin`), or through a top-level function whose body calls it (the function is inlined where it is called) — is `loom.policy-out-of-scope` ("policy X is declared in context A; policies are context-local — redeclare it in B"), whichever file declares the policy. Sharing a policy across contexts (a subdomain- or system-level policy) is not supported yet.

The call is **inlined at the gate** — no function is emitted, and the `ForbiddenError` message keeps the author's source text:

```ts
if (!(currentUser.role === "agent" || (currentUser.permissions).includes("support.ticketsClose")
   || (currentUser.permissions).includes("support.ticketsAdmin") && aggregate.priority < 10))
  throw new ForbiddenError("Forbidden: IsAgent() or CanClose(priority)");
```

| Situation | Diagnostic |
| --- | --- |
| Wrong argument count at the call site | `loom.policy-fn-arity` |
| Return type is not `bool` | `loom.policy-fn-return-type` |
| A policy function (transitively) references itself | `loom.policy-fn-cycle` |

An access rule is written as a policy, not as an operation. A `precondition` or a `requires` that uses the answer of an operation which reads `currentUser` for that answer, directly or through a local, is `loom.precondition-caller-answer`; what the operation only writes or emits does not count. So is one that uses the answer of a sent query or command whose handler reads `currentUser` in what it returns; what its rows are filtered by and its own gates do not count. A gate reads a missing claim as unknown, and a body means what it says.

```ddd
policy IsMine(r: string): bool = currentUser.role == r
aggregate Ticket {
  private operation isMine(r: string): bool { return currentUser.role == r }
  operation close(r: string) { precondition isMine(r)  … }     // loom.precondition-caller-answer
  operation settle(r: string) { precondition IsMine(r)  … }    // accepted
}
```

## `policy { … }` — the `local` floor and `deny`

The **block** form of `policy` is a context member that sets per-aggregate access on top of the tenant floor `is tenantOwned` installs. `allow` carries a `ReadLevel`: `local` — the caller's own tenant, `tenant == currentTenant`, which is also **the default** for an aggregate no rule names — or `own` (see [Row rules, `when` and `own`](#row-rules-when-and-own)); the optional `write` verb selects the write access. `deny` is the all-or-nothing carve-out and **wins** over any `allow`.

```ddd
policy {
  allow local on Ticket       // the own-tenant floor (the default, spelled explicitly)
  allow write local on Ticket // the same floor for writes
  deny on Secret              // Secret is invisible: findAll → [], findById → 404
  deny write on Plan          // Plan is read-only: mutations 404
}
```

Data visibility is flat: no level reaches another tenant's rows. Reach beyond the own tenant is a share or a row rule.

Each rule rides the query seams the tenant floor already uses — no new backend plumbing:

::: tabs backend
== node
```ts
// <ctx>/read-scopes.ts — `allow local on Ticket`: the floor
export function ticketScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : eq(schema.tickets.tenant, whose(use).operatingTenant),
  );
}
// `deny on Secret` composes as an always-false predicate beside the floor
export function secretScope(use: ReadBy): SQL | undefined {
  return and(
    drops(use, "tenantOwned") ? undefined : eq(schema.secrets.tenant, whose(use).operatingTenant),
    and(isNull(schema.secrets.id), isNotNull(schema.secrets.id)),
  );
}
```
== dotnet
```csharp
// Infrastructure/Persistence/AppDbContext.cs
modelBuilder.Entity<Ticket>().HasQueryFilter("TenantIdFilter", x => x.TenantId == _currentUser.User.TenantId);
modelBuilder.Entity<Organization>().HasQueryFilter("IdFilter", x => x.Id == __SelfScopeId_Organization_0);  // registry self-scope
```
```csharp
// <Context>/Infrastructure/Configurations/SecretConfiguration.cs — `deny on Secret`
builder.HasQueryFilter("Filter2", x => false);
```
== python
```python
# app/host/read_scope.py
criteria.append(with_loader_criteria(TicketRow, (TicketRow.tenant_id == user.tenant_id), include_aliases=True))
```
::: end

| Situation | Diagnostic |
| --- | --- |
| Target names no aggregate in this context | `loom.policy-unknown-aggregate` / `loom.policy-deny-unknown-aggregate` |
| A level on the tenant registry, whose rows are tenants (it takes the registry rung), or a share on an aggregate with no tenant | `loom.policy-target-not-tenant-owned` |
| Two rules select a level for the same aggregate / access / `when` | `loom.policy-duplicate-target` / `loom.policy-deny-duplicate` |
| A `deny` that shadows an `allow` for the same aggregate (the allow is dead) | `loom.policy-deny-shadows-allow` |

Full semantics, the registry self-scope, and the per-backend seams: [`../tenancy.md`](../tenancy.md) and [`../auth.md`](../auth.md#deny-carve-outs).

### Row rules, `when` and `own`

Visibility composes per aggregate and per access as `Base ∧ ((Reach ∧ Floor) ∨ Shares) ∧ ¬Deny` (D-SHARING):

- `allow <level> on X [as x] [when <cond>] [where <predicate>]` gives the callers `<cond>` admits that level, narrowed to the rows `<predicate>` admits. `<cond>` reads the caller only (`currentUser` claims compared with `==` / `!=`, combined with `and` / `or` / `not`). A caller reaches the union of the levels whose `when` admits it; with no level rule the reach is `local`, and once level rules exist a caller no `when` admits reaches nothing.
- `own` is `local` AND `createdBy == currentUser.id`; the aggregate needs `is attributed`.
- On an aggregate with **no tenant** the floor is every row: `local` is every row and `own` every row the caller created ([example](../auth.md#rules-without-a-tenant)). Node only; a frozen backend refuses the rule (`loom.target-frozen-unsupported`). In a system with a tenancy such an aggregate is shared data, so a rule on it reads the token's `permissions` or the caller's id, not `currentUser.role` (`loom.tenancy-tenantless-gate`).
- `allow [read|write] on X as x where <predicate>` is a **share**: it shows the rows the predicate admits whatever the caller's reach. Each alternative goes through a share record — an `exists S as s where …` tied to the row's own tenant (`s.tenant == x.tenant`), naming the caller (a column of `s` compared with `currentUser` or `currentTenant`), with `S` `tenantOwned` and no rule widening who may write it. A rule on `S` itself that names the caller lets a grantee read its grants. When a share grants write, every `create` of `S` requires `exists X for write as x where x.id == …`.
- `allow [write] on <Registry> when <cond>` is the **registry rung**: the callers `<cond>` admits read (with `write`, change) every tenant's registry row, and so may switch into any tenant — their arm of the registry's reach stands without its self-scope. `when` is required. The rung only widens (every other caller keeps its own tenant's row). It is valid on the `is tenantRegistry` aggregate only; across tenants, a rule widens access through a share record or this rung and nothing else. A handler that must read every tenant's rows says so in code: `X.all(C) ignoring tenantOwned`, behind a permission.
- `x` is the row; a predicate is compiled into the query, so it uses field comparisons, `exists <Aggregate> as s where …` and policy functions — which take the row's aggregate or an `X id` and are inlined.
- A read rule never widens the write scope: a mutation loads its row through the read scope AND the write scope.

**Absent claims.** A claim the token does not carry (or a role outside `roles { }`) is unknown in every authorization predicate. Only a compare with a name of the catalogue shows that the caller has a known role; one with a parameter, a field or any other value asks for a known role as well. Only `== null` and `!= null` ask whether it is there; otherwise a grant, reach, gate or mask admits only on true, and a `deny` removes rows unless it is false (node; frozen targets compare with null). See [`../auth.md`](../auth.md#a-caller-without-an-optional-claim).

**Writing a registry row.** `write <Registry> requires <expr>` admits a rename or delete by the caller's role in the tenant they operate in, and the registry row's own filter keeps it visible to its own tenant only. `allow write on <Registry> when …` is the registry rung above: it opens every tenant's row.

```ddd
policy { write Org requires currentUser.role == owner }
```

```ddd
policy GranteeIsMe(s: CategoryShare): bool = s.grantee == currentUser.tenantId
policy SharedWithMe(p: Product): bool =
  exists CategoryShare as s where s.category == p.category and s.tenant == p.tenant and GranteeIsMe(s)

policy {
  allow read on CategoryShare as s where GranteeIsMe(s)
  allow write on Category as c where exists CategoryShare as s where s.category == c.id and s.tenant == c.tenant and s.grantee == currentUser.tenantId and s.write
  allow on Product as p where SharedWithMe(p)
  allow local on Note when currentUser.role == manager
  allow own on Note when currentUser.role == clerk
}
```

::: tabs backend
== dotnet
```csharp
// Infrastructure/Persistence/AppDbContext.cs
modelBuilder.Entity<Product>().HasQueryFilter("TenantIdFilter", x => (x.TenantId == _currentUser.User.TenantId) || (this.Set<CategoryShare>().Any(q_s => q_s.Category == x.Category && q_s.TenantId == x.TenantId && q_s.Grantee == _currentUser.User.TenantId)));
modelBuilder.Entity<Note>().HasQueryFilter("Filter1", x => ((_currentUser.User.Role == "manager") && (x.TenantId == _currentUser.User.TenantId)) || ((_currentUser.User.Role == "clerk") && ((x.TenantId == _currentUser.User.TenantId) && (x.CreatedBy == _currentUser.User.Id))));
```
```csharp
// Infrastructure/Repositories/CategoryRepository.cs — the write scope every mutation loads through
var inScope = await _db.Categories.AnyAsync(x => x.Id == id && ((x.TenantId == RequestContext.Current!.CurrentUser!.TenantId) || (_db.Set<CategoryShare>().Any(q_s => q_s.Category == x.Id && q_s.TenantId == x.TenantId && q_s.Grantee == RequestContext.Current!.CurrentUser!.TenantId && q_s.Write))), cancellationToken);
```
::: end

| Situation | Diagnostic |
| --- | --- |
| A `where` that is not a query predicate, or never reads the row | `loom.policy-row-not-queryable` |
| A `when` that reads the row, or tests anything but claims (a bool claim by itself, or a claim comparison) | `loom.policy-when-not-caller-only` |
| `own` on an aggregate with no `createdBy` | `loom.policy-own-no-creator` |
| A composing rule on an aggregate in an inheritance hierarchy | `loom.policy-scope-inheritance-unsupported` |
| Read scopes that reach each other through `exists` | `loom.policy-row-cycle` |
| A share not going through a share record (a row rule that widens by a field of the row) | `loom.policy-cross-tenant-unanchored` |
| A registry rung with no `when` | `loom.cross-tenant-rung-ungated` |
| A rung (`allow [write] on X when …`) on anything but the `is tenantRegistry` aggregate | `loom.policy-rung-not-registry` |
| `allow crossTenant …` | `loom.removed-cross-tenant` |
| A write share whose record's `create` does not require write access to the shared row | `loom.share-create-ungated` |
| A row-rule verb other than `read` / `write` | `loom.policy-unknown-rule` |

Worked example and the node output: [`../tenancy.md`](../tenancy.md#the-policy--block--levels-row-rules-and-deny).

### Sharing — `shareable`

`has sharing` on a `tenantOwned` aggregate X lets its rows be shared with people of their tenant. `sharing` ([capability vs macro](../capabilities.md#relationship-to-macros)) writes `is shareable` on X and emits ordinary declarations beside X, into its context (`unfold` ejects them as editable source, and an authored declaration of the same name wins). It applies only as `aggregate X has sharing`, and every name it emits carries X, so two shareable aggregates in one context never collide:

- `aggregate XShare is tenantOwned` — the target (`x: X id`), the grantee (`user: <user id type>`), `write: bool`, `revoked: bool`, a `create` that emits `XShared`, and `operation revoke()` that emits `XUnshared`; both require `exists X for write as x where x.id == <x> and x.tenant == currentTenant` — the sharer may write the row, in its own tenant;
- `policy XGranteeIsMe(s: XShare)` — the share is live, names `currentUser.id`, and sits in the operating tenant (`s.tenant == currentTenant`);
- `policy XSharedWithMe(x: X)` — X has such a share **in X's own tenant**;
- `policy XSharing` — a grantee reads the shares addressed to it, reads X where `XSharedWithMe`, and writes X where a share with `write` is addressed to it.

A share row belongs to the sharer's tenant; it counts only when it sits in the shared row's own tenant, so a share another tenant writes opens nothing. A plain share stays in the row's tenant: a share naming a person of another tenant opens nothing while that person operates in their own tenant. With a `tenantMembership` aggregate H in the system, a person grantee must be an active member of the sharing tenant: XShare's `create` adds `requires exists H as m where m.user == user and m.status == HStatus.active` (403), read through the tenant floor, so it is the sharer's tenant's membership row (`granteeKind != ShareGranteeKind.User or …` under `tenants: linked`). A grant opens the row, not its fields: `mask unless` still redacts by the grantee's own principal. A `softDeletable` row's shares open nothing once it is deleted: the `not isDeleted` filter ANDs onto the whole read scope, shares included. A query-time projection reads each source under that source's full row scope (floor, reach, shares and `deny`); one served off the aggregate's host is `loom.share-host-bypass`.

`allow share on X [when <caller-only expr>]` decides who may create or revoke a share: XShare's `create` and `revoke` carry it as a leading `requires` (403). With no rule nobody may share. The unfold's own `requires exists X for write …` follows it (403): the row must be in the caller's operating tenant and inside X's write scope, so a colleague an `allow write own` rule keeps off the row may not share it. The share surface is XShare's own derived routes: `POST /api/<x>_shares`, `GET /api/<x>_shares` (the caller's tenant's shares and the ones addressed to it), `POST /api/<x>_shares/{id}/revoke`.

```ddd
aggregate Category is tenantOwned, optimisticallyConcurrent has sharing, crud { name: string }
policy { allow share on Category when currentUser.role == manager }
```

::: tabs backend
== node
```ts
// <ctx>/read-scopes.ts — Category's read scope: the floor OR a live share addressed to the caller
or(eq(schema.categories.tenant, userOf(this.#work.caller).operatingTenant), sql`exists (select 1 from ${schema.categoryShares} where ${and(and(and(eq(schema.categoryShares.category, schema.categories.id), eq(schema.categoryShares.tenant, schema.categories.tenant)), and(not(eq(schema.categoryShares.revoked, true)), and(eq(schema.categoryShares.user, userOf(this.#work.caller).id), eq(schema.categoryShares.tenant, userOf(this.#work.caller).operatingTenant)))), /* CategoryShare's own read scope */)})`)
// <api>/routes.ts — the share gate, then write access to the row
if (!(currentUser.role === "manager")) throw new ForbiddenError("Forbidden: allow share on Category");
if (!(((await new CategoryRepository(work).findWritableByIdAndTenant(Ids.CategoryId(body.category), currentUser.operatingTenant, /* … */ currentUser)) !== null))) throw new ForbiddenError("Forbidden: exists Category for write as x where x.id == category and x.tenant == organizationContext.org");
```
::: end

`sharing(partners: P)` limits tenant grantees to partners of the sharer's tenant, where `P` is the aggregate the tenancy block's `partnership using` entry binds ([partnership](#partnership-between-tenants--partnership-using)). Its share names a grantee by kind (`granteeKind: ShareGranteeKind`, the stdlib's `enum { Partner, User }`, `partner: <Registry> id?`, `user: <user id type>?`, with two grantee invariants); a person share still counts only in the sharer's tenant. The share's `create` adds `requires granteeKind != ShareGranteeKind.Partner or exists P as l where l.other == partner` (403). `XGranteeIsMe`'s tenant arm adds `exists P as l where l.other == s.tenant`, so a tenant share counts only while the reader's tenant holds a partner row naming the sharer's tenant. After an unlink the row closes and the share row stays; a re-link opens it again.

| Situation | Diagnostic |
| --- | --- |
| `shareable` in a system with no `tenancy using <Registry>` block | `loom.shareable-no-tenancy` |
| `shareable` on an aggregate that is not `tenantOwned` | `loom.shareable-not-tenant-owned` |
| `allow share on X` where X is not `shareable` | `loom.policy-share-not-shareable` |
| A share `when` that reads anything but the caller | `loom.policy-when-not-caller-only` |
| A projection on a deployable that does not host the shareable aggregate's context reads it | `loom.share-host-bypass` |
| `shareable` on an event-sourced or `shape: document` aggregate (its share rules quantify with `exists`) | `loom.exists-unsupported` |
| `shareable` on an aggregate in an inheritance hierarchy | `loom.policy-scope-inheritance-unsupported` |
| `is shareable` on X with no `XShare` aggregate (with its `revoke`) beside it | `loom.shareable-no-share` |
| `has sharing` on a context | `loom.macro-target-mismatch` |
| `sharing(partners: P)` where no `partnership using P` binds `P` | `loom.share-partners-not-partnership` |

### Membership — `tenantMembership`

`membership using H(manage: M, profileReaders: P, founderRole: F, inviteTtl: D)` in the tenancy block (`tenancy using <Registry> { … }`) makes the author's aggregate H one person's membership of one tenant: the same user holds a row in each tenant they belong to, and erasing the user fans out across them. H is tenant data: it sits in a `has multitenancy` context or is `is tenantOwned` itself. The entry applies the `tenantMembership` macro to H; applying that macro by hand is an error that points to the block, because the role lookup reads the block. Its names carry H, and every member is an ordinary declaration (an authored one of the same name wins, `unfold` ejects the lot). `founderRole:` names the catalogue role a tenant's founding owner is invited with (a role of `roles { }`, never a string); `inviteTtl:` is the number of days an invite stays bindable, 14 when absent.

With the entry, the registry's context also gets `published event <Registry>Founded { tenant, owner }`, and the registry's `create` takes an input-only `owner` e-mail, which the event carries (`sensitive(pii)` where the catalogue declares `pii`) and the row does not store. The founding listener below invites it.

Into H: `user` (optional until the row is bound), `role`, `name` (`""` until bound), `email` (both `sensitive(pii)` and `mask unless P()`, or `mask unless false` with no `profileReaders`: nobody reads them), `stamped invitedAt: datetime?`, `protected status: HStatus = invited`, and:

- `create(email, role)` — the invite. Gated by `currentUser.isSystem or currentUser.permissions.contains(M)`; its request carries only `email` and `role` (the bind writes `user` and `name`), it refuses (422, naming the field) a missing or blank value, or one without the shape of an e-mail address (the founding write, run as the system principal, takes the registry's `owner` as written), and, where the system has a `roles { }` catalogue, a role outside it, answers 409 when the tenant already holds an active row for the address or a pending one that has not expired (compared case-insensitively; expired, revoked, left and erased rows do not block; the answer says which, and that an open invite is revoked first), writes a row with no user and raises `HInvited { member, email, role }`, the hook an author sends mail from.
- `operation changeRole(role)` and `operation revoke()` (status `revoked`) — the same gate, on an invited or active row; `changeRole` also refuses a role outside the catalogue (422 on `role`). `remove` is the aggregate's delete verb (`H.remove(h)`), so the operation is `revoke`.
- `operation leave()` — the member's own act, the last owner's included.
- `operation erase()` — blanks `name` and `email`, status `erased`. The invite's gate, which the system principal of the erase-everywhere workflow passes. A person erases their own memberships by creating an `HErasure`.

**The founder ceiling.** With `founderRole: F`, `M` alone never gives F or takes it away: only a caller whose membership role in the operating tenant is F, or the system principal, may invite with F, `changeRole` to or from F, or `revoke` or `erase` a member who holds it. Without `founderRole:` the four carry `M` alone.

**A revocation and earlier invites.** A sign-in does not bind an invite issued before the person's latest `revoke` or `erase` in that tenant, whatever address it names (a row with no invite time counts as earlier; `leave()` is not a revocation): the row stays pending, and an invite made afterwards binds as usual.

```ddd
membership using Member(manage: membersManage, founderRole: owner)
// unfold:
//   operation revoke() requires currentUser.permissions.contains(membersManage) … and (currentUser.isSystem or currentUser.role == owner or this.role != owner) { … }
```

```ts
// node: the operation's gate
if (!((currentUser.isSystem === true || currentUser.permissions.includes("core.membersManage")) && (currentUser.isSystem === true || currentUser.role === "owner" || this._role !== "owner"))) throw new ForbiddenError(…);
```

A tenant holds one membership of a person: a partial unique index on (tenant, user) over active rows. On a database that already holds two active rows of one person in a tenant, the migration that adds the index refuses first, naming up to twenty `(tenant, user)` pairs and the total; no row is changed, so revoke all but one of each and apply it again.

Beside H: `enum HStatus { invited active left revoked erased }`, `published event HInvited is tenantOwned` (carries the invited row's tenant; published, so a listener in another context — the registry's — can take it), `aggregate HErasure` (the data subject's request, shared data; its `create` emits `HUserErased`; its reads are refused, under either enforcement, until a `policy { read HErasure requires … }` line opens them), `event HUserErased` (shared: it carries no tenant), `criterion HOfUser`, `workflow HEraseEverywhere`, which reads the user's memberships `ignoring tenantOwned` and emits `HEraseDue` for the tenant of each, and `workflow HEraseInTenant`, which inside `with currentTenant = e.tenant { … }` sends `HEraseOne` for each of the user's rows there (its handler runs `erase()`). Each tenant is delivered on its own: a tenant that cannot be entered leaves its delivery parked and the others finish. H's rows name their `tenant` on the wire, and the context gets `projection My<Registry> { tenant: <Registry> id  name: string?  role: string }` — the caller's own active memberships in every tenant, read `ignoring tenantOwned` and joined to the registry for the name — read by `query MyMemberships { }  queryHandler MyMemberships(q: MyMemberships): My<Registry>[]`: the tenant switcher's "Your tenants" source — which `routes` mounts tenant-less on an api that routes H's subdomain, `route GET "/me/memberships" send Ctx.MyMemberships` (a route the author writes at that path wins); on node a signed-in caller with no membership in the operating tenant still reaches that feed and `GET /api/auth/me` (`currentUser.role` reads null there), and no other route — unless the registry rung admitted their switch into that tenant, an access-recorded entry that needs no membership (`currentUser.role` reads null, so a role gate refuses them).

**Default deny.** Every member the entry writes carries its gate, so under `enforcement: denyByDefault` the author writes only the read policy of their own aggregates:

```ddd
aggregate Member is tenantOwned { }
// `isSystem`: the erase-everywhere fan-out loads each row as the system principal
policy { read Org requires not currentUser.isSystem  read Member requires currentUser.isSystem or currentUser.permissions.contains(membersManage) }
// unfold, among the rest:
//   operation erase() requires currentUser.isSystem or currentUser.permissions.contains(M) { … }
//   projection MyOrg requires !currentUser.isSystem { … }
//   query MyMemberships { }
//   queryHandler MyMemberships(query: MyMemberships): MyOrg[] requires !currentUser.isSystem { … }
//   workflow MemberEraseEverywhere requires false { … }
//   workflow MemberEraseInTenant { … }
//   workflow MemberFounding requires false { … }          // with `founderRole:`
```

```ts
// node: the operation's gate
if (!(currentUser.isSystem === true || currentUser.permissions.includes("core.membersManage"))) throw new ForbiddenError(…);
```

`HEraseEverywhere` and `HEraseInTenant` run as the system principal, and a gate holds for that principal too: it passes only through `isSystem`. A `read H` gate, or an authored `erase()`, that refuses it would leave the erased person's rows in place, so it is an error, **`loom.tenant-membership-erase-gate`**.
<!-- gate: `test/macro/tenant-membership.test.ts` -->

The two workflows' instance reads are closed because an instance is started by an event with no tenant. `HErasure`'s reads are refused until a `policy { read HErasure requires … }` line opens them; leaving it out is a warning.

**Replacing the invite.** An authored unnamed `create` on H replaces the generated one, as an authored `changeRole` or `revoke` replaces the generated operation. The replacement carries its own gate, so the author writes the founder ceiling in it (and may narrow it), and the replacement's preconditions are the only checks of its arguments:

```ddd
aggregate Member is tenantOwned {
  create(email: string?, role: string)
    requires currentUser.isSystem or currentUser.permissions.contains(membersManage) and (role != owner or currentUser.role == owner) {
      precondition email != null
      email := email
      role := role
      emit MemberInvited { member: id, email: email ?? "", role: role }
    }
}
```

```ts
// node: the create's gate
if (!(currentUser.isSystem === true || currentUser.permissions.includes("core.membersManage") && (role !== "owner" || currentUser.role === "owner"))) throw new ForbiddenError(…);
```

The one-pending-invite check belongs to the membership table, so it holds for a replacement too. The founding listener calls `create(email, role)`, so a replacement keeps those two parameters. Two macros that each write an unnamed `create` are still refused.

**Joining.** A member joins through the invited row. On a request whose caller holds no active row in the operating tenant, the server first binds every invited row addressed to the caller's e-mail, when `currentUser.emailVerified` is true: the e-mail is compared case-insensitively, a row invited more than `inviteTtl` days ago (14 by default) never binds (a row with no `invitedAt`, such as a seed row, does), and binding sets `user`, `status` active and, when the principal declares `name`, the member's name. There is no accept step. It claims one row per tenant, the oldest invite, and none in a tenant where the caller is already active. Besides that miss path, the own-memberships feed (the landing page's read) runs it for every caller, so a person active in one tenant sees an invite into another; no other request of a bound member runs it, and the e-mail is never read again once a row is bound.

```ddd
roles { admin grants [membersManage]  clerk }
user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
subdomain People {
  permissions { membersManage }
  tenancy using Org { membership using Member(manage: membersManage, profileReaders: Readers) }
  context People has handlers {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Member is tenantOwned, optimisticallyConcurrent { }
    // …
  }
}

test e2e "an invite binds on the first verified request" against api {
  as { id: "admin", tenantId: "00000000-0000-4000-8000-0000000000a1" }
  let h = PeopleApi.createMember(email: "Hana@X.test", role: "clerk")
  as { id: "hana", tenantId: "00000000-0000-4000-8000-0000000000a1", email: "hana@x.test", emailVerified: true }
  expect(PeopleApi.myMemberships().first().role).toBe("clerk")
}
```

```ts
// node, auth/middleware.ts — the miss path
let role = user.isSystem === true || tenant === "" ? null : await roles.roleOf(String(user.id), tenant);
if (role === null && user.isSystem !== true && user.email != null && user.emailVerified === true) {
  await roles.bind(String(user.id), String(user.email), null);
  if (tenant !== "") role = await roles.roleOf(String(user.id), tenant);
}
```

An active membership also admits the operating-tenant switch: a caller whose `x-tenant-context` names a tenant in which they hold an active row of H operates in that tenant, whatever their home tenant ([`tenancy.md`](../tenancy.md)). The switch first binds any invite the caller's verified e-mail claims, so an invited or founding caller's first request can already name the tenant.

With `founderRole: F`, the membership also writes the founding listener, `workflow HFounding` (`MemberFounding` for `Member`), which reacts to [`<Registry>Founded`](../tenancy.md#founding-a-tenant--registryfounded):

```ddd
system Shop {
  user { id: string  tenantId: Org id  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  roles { admin grants [membersManage] }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage, founderRole: admin) }
    permissions { membersManage, orgFound }
    sensitivity { pii }
    context People has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Member is tenantOwned, optimisticallyConcurrent { }
      policy { write Org requires currentUser.permissions.contains(permissions.orgFound) }   // founding is a system admin's permission
      // unfold:
      //   command MemberInviteFounder { email: string?  role: string }
      //   commandHandler MemberInviteFounderHandler(cmd: MemberInviteFounder) {
      //     let invite = Member.create(email: cmd.email, role: cmd.role)
      //   }
      //   workflow MemberFounding {
      //     founded: Org id
      //     create(e: OrgFounded) by e.tenant {
      //       if e.owner != null {
      //         with currentTenant = e.tenant {
      //           send MemberInviteFounder { email: e.owner, role: admin }
      //         }
      //       }
      //     }
      //   }
    }
  }
  api ShopApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable api {
    platform: node  contexts: [People]  resources: [state]  port: 3000
    auth: required  tenant: user.tenantId  serves: ShopApi
  }
}
```

```ts
// node: <context>/<workflow>.workflow.ts — the reactor the dispatcher runs on OrgFounded
if (e.owner !== null) {
  await inTenant(work, e.tenant, { site: "People" }, async (work) => {
    const members = new MemberRepository(work);
    const invite = await newMember(work, { email: e.owner, role: "admin" });
    await members.insert(invite);
  });
}
```

So a tenant founded with an `owner` e-mail gets a pending row for that e-mail in the founder role, which binds on the first request that carries it verified; a tenant founded with none (a seeded one) invites nobody. Without `founderRole:`, creating a tenant writes no row of H, and the model's own code invites the first member (a seed row, or a `create` by a caller holding `M`, the system principal included).

`P` is the author's own parameterless function policy and is not emitted: a served sensitive field must say who reads it, and `mask unless` reads only `currentUser`. `M` is a permission of the catalogue, granted to the roles that manage members in `roles { }`.

| Situation | Diagnostic |
| --- | --- |
| `tenantMembership` in a system with no `tenancy using <Registry>` block | `loom.tenant-membership-no-tenancy` |
| `has tenantMembership` written by hand instead of a `membership using` entry | `loom.tenant-membership-not-bound` |
| `membership using H` where H is not tenant data | `loom.tenant-membership-not-tenant-owned` |
| `membership using H` without `manage` | `loom.tenant-membership-no-manage` |
| `membership using H(inviteTtl: 0)` | `loom.tenant-membership-invite-ttl` |
| `founderRole:` naming no role of `roles { }` | `loom.macro-arg-unresolved-ref` |
| `membership using H` where `user { }` lacks `email`, `emailVerified` or `permissions` | `loom.tenant-membership-user-fields` |

### Partnership between tenants — `partnership using`

`partnership using P(manage: M)` in the tenancy block (`tenancy using <Registry> { … }`) makes the author's aggregate `P` the partnership between tenants, so that sharing and events can cross between two partner tenants. `M` is a declared permission (`permissions { orgsLink }`); only a caller holding it in the token makes or ends a partnership. A partnership is two plain tenant-owned `P` rows, one in each tenant, and the two tenants are partners only while both rows exist. The entry applies the `partnership` macro to `P`; it writes these declarations into and beside `P` (`unfold` ejects them as editable source, and an authored declaration of the same name wins):

- into `P`: `other: <Registry> id`, a `create(other)` that begins `requires currentUser.permissions.contains(permissions.M)` (403) and raises `PLinked { partner, other }`, and a `destroy` with the same gate;
- `event PLinked` / `event PUnlinked { partner: P id  other: <Registry> id }` and `criterion PTo(o)` (`other == o`);
- `command LinkP { a, b }` and `commandHandler LinkPHandler`, which writes a row in `a` naming `b` and a row in `b` naming `a`, each inside `with currentTenant = … { }`, in one transaction;
- `command UnlinkP { a, b }` and `commandHandler UnlinkPHandler`, which deletes both rows the same way and raises `PUnlinked` for each.

`P` is `tenantOwned`, and the fields the author adds to it are optional or defaulted: a link writes `other` only. Each tenant reads its own partners through the ordinary tenant floor. A seed links two tenants by writing both rows as `raw` rows. The author routes the two commands from an `api`. Each `with` block runs in a request frame, so it is an ordinary override: it warns (`loom.with-tenant-override`) and writes a `tenant-override` log line.

```ddd
subdomain Ops {
  permissions { orgsLink }
  tenancy using Org { partnership using Partner(manage: orgsLink) }
  context Directory {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Partner is tenantOwned, optimisticallyConcurrent { note: string? }
  }
}
api Admin {
  route POST "/partners/link" send Directory.LinkPartner
  route POST "/partners/unlink" send Directory.UnlinkPartner
}
```

::: tabs backend
== node
```ts
// <ctx>/dispatch.ts — dispatchLinkPartner: both rows in one transaction
await work.join(async (work) => {
  await inTenant(work, cmd.a, { site: "Directory" }, async (work) => {
    const partners = new PartnerRepository(work);
    const ab = await newPartner(work, { other: cmd.b }); // its gate asks for orgsLink
    await partners.insert(ab);
  });
  await inTenant(work, cmd.b, { site: "Directory" }, async (work) => { /* the row in b naming a */ });
});
```
::: end

| Situation | Diagnostic |
| --- | --- |
| `partnership(…)` in a system with no `tenancy using <Registry>` block | `loom.partnership-no-tenancy` |
| `partnership(…)` written by hand, not through the tenancy block | `loom.partnership-not-bound` |
| the bound aggregate is not `tenantOwned` | `loom.partnership-not-tenant-owned` |
| `manage:` names no declared permission | `loom.macro-arg-unresolved-ref` |

### `read` — who may read an aggregate

The same block holds each aggregate's **read gate**: one `read <Aggregate> requires <expr>` line that covers every read of it — the list `GET /<plural>`, the by-id `GET /<plural>/{id}`, each repository find's route, the audit history read, the scaffolded List page, and every `queryHandler` / `commandHandler` whose body reads the aggregate (a hand-written routed handler gets the gate as a leading `requires`, so it answers the same 403 as the derived routes; a handler reading several gated aggregates carries one gate per aggregate, in first-read order). It is evaluated **before** the load (403, so `/{id}` answers the same for an existing and a missing id — no existence oracle) and may read only `currentUser` and constants. An exposure gate (`pagedHandler(requires:)`, a route / handler `requires`) still ANDs on top. A repository `find` carries no `requires` of its own.

```ddd
policy {
  read Order requires currentUser.role == clerk
  read Product requires true          // intentionally public
}
```

::: tabs backend
== node
```ts
// <api>/routes.ts — GET /orders/{id}
if (!(currentUser.role === "clerk")) throw new ForbiddenError("Forbidden: find byId");
```
== dotnet
```csharp
// <Context>/Application/Orders/Queries/GetOrderByIdHandler.cs
if (!(currentUser.Role == "clerk")) throw new ForbiddenException("Forbidden: find byId");
```
== elixir
```elixir
# lib/<app>_web/<api>/order_controller.ex — show/2
if not (current_user.role == "clerk") do
```
== python
```python
# app/<api>/<segment>.py — GET /orders/{id}
if not (current_user.role == "clerk"):
```
== java
```java
// <api>/OrdersController.java — getOrderById
if (!(Objects.equals(currentUser.role(), "clerk"))) throw new ForbiddenException("Forbidden: find byId");
```
::: end

| Situation | Diagnostic |
| --- | --- |
| The gate reads a row field (or anything but `currentUser` / constants) | `loom.policy-read-gate-not-current-user` |
| Two `read` rules for one aggregate | `loom.policy-duplicate-target` |
| The target is not an aggregate of this context | `loom.policy-unknown-aggregate` |
| The gate is not `bool` | `loom.requires-not-bool` |
| A rule starts with a word other than `allow` / `deny` / `read` | `loom.policy-unknown-rule` |

`read` is not a keyword: it heads a rule only inside `policy { }` and stays an ordinary identifier elsewhere (a permission, an operation, `let read = SalesApi.getOrderById(id: o.id)`). There is no `find … requires` clause (see [`../auth.md`](../auth.md#read-gates-live-in-the-policy-block)).

## `mask unless` — field read redaction

A property may carry a trailing `mask unless <expr>`: the field is **redacted (null on the wire) unless** the predicate holds — "sensitive everywhere, shown only to the authorised". Like a read gate the predicate is param-free and **`currentUser`-only** (`loom.field-mask-not-current-user`); it is evaluated at read projection, never against the row.

```ddd
aggregate Ticket is optimisticallyConcurrent {
  salary: int mask unless currentUser.permissions.contains(permissions.salaryUnmask)
}
```

Redaction lands at the **response boundary** — every read route and explicit query handler routes the aggregate through a masked serializer — and is **fail-closed**: an unauthenticated request always redacts. Internal audit/provenance snapshots keep the real value.

A page reads a masked field, and a `derived` computed from one, as a value that may be absent, so a call on it needs a null test: `n.code.toUpper()` is refused (`loom.nullable-receiver`), `n.code != null ? n.code.toUpper() : ""` is not. A masked list shows as an empty one in `For`, `Table`, `DataGrid` and `join`, and a masked `bool` as a dash in `n.paid ? "yes" : "no"`.

::: tabs backend
== node
```ts
// <context>/ticket.wire.ts
export function ticketWire(ticket: ReadOnlyTicket, currentUser: User | null) {
  return wire({ id: ticket.id as string, salary: currentUser !== null && ((currentUser.permissions).includes("support.salaryUnmask")) ? ticket.salary : null, … });
}
```
```ts
// <api>/routes.ts — every read route projects through it
const viewer = c.get("currentUser") ?? null;
return answer(c, wireList(result.map((r) => ticketWire(r, viewer))), 200);
```
== python
```python
# app/<context>/repository.py — reads the ambient principal, no caller-passed arg
def to_wire_masked(self, ticket: Ticket) -> dict[str, object]:
    wire = self.to_wire(ticket)
    viewer = current_user()
    if not (viewer is not None and ("support.salaryUnmask" in viewer.permissions)):
        wire["salary"] = None
    return wire
```
== elixir
```elixir
# api_elixir_web/<api>/ticket_controller.ex — the principal comes off the process dictionary
wire = serialize_unmasked(record)
wire = if current_user != nil and (Enum.member?(current_user.permissions, "support.salaryUnmask")),
         do: wire, else: Map.put(wire, "salary", nil)
```
::: end

A mask follows the value, not only the field: copying a masked value into a result, a stored field, an event or a message is refused (`loom.mask-flow`) unless the expression is written `exposed(…)`, which warns on every build ([domain modeling](03-domain-modeling.md#what-internal-and-secret-promise)). So is a capability `filter` or a policy rule that picks rows by a masked field: `allow local on Memo as m where exposed(m.desk) == currentUser.desk`. So is a refusal it decides, whether by a `precondition`, a gate, a declared error or an `invariant`, unless the caller is held to the mask.

Two more gates guard the read paths a mask cannot reach: `loom.mask-flow` (a query-time projection with no `select` would answer its source's masked fields in clear; what a `select` computes from one is null for a caller the mask refuses), and `loom.field-mask-unsupported` (a backend hosting the aggregate does not emit read redaction yet — it names the backends, so the gate is honest rather than silent).

## `currentUser` — claim access in domain logic

`currentUser` is a magic identifier resolving to the typed principal, in scope wherever an expression evaluates **per request**: operation and workflow bodies, `requires` gates, `mask unless` predicates, aggregate `test` bodies, and query filters (a `criterion` body, a repository `find`'s `where`). It is a compile error (`loom.currentuser-not-in-request-scope`) in an invariant, a derived property, or a `function` body — those can run outside a request.

```ddd
criterion TicketsMine of Ticket = assignee == currentUser.id
```

::: tabs backend
== node
```ts
// <context>/ticket.repository.ts — currentUser is a method param, parametrised into the bind
async mine(currentUser: User): Promise<Ticket[]> {
  const ticketRows = await conn.select().from(schema.tickets)
    .where(eq(schema.tickets.assignee, currentUser.id));
  // …
}
```
```ts
// <api>/routes.ts — the route threads the verified principal in
const currentUser = c.get("currentUser") as User;
const result = await repo.mine(currentUser);
```
== dotnet
```csharp
// Repo signature: Task<...> Mine(User currentUser, CancellationToken ct)
// The Mediator handler injects ICurrentUserAccessor and calls _repo.Mine(_currentUser.User, ct).
// The EF predicate lifts currentUser.Id via Linq-to-Entities — no string interpolation hits SQL.
```
== elixir
```elixir
def mine(current_user) do
  Repo.all(from t in Ticket, where: t.assignee == ^current_user.id)
end
```
::: end

Two honest gaps: a **workflow body** may not call a `currentUser`-bound find (`loom.workflow-currentuser-find` points at `getById` or the route layer), and a **page, component or frame** reading `currentUser` on a deployable that binds no verified session is `loom.current-user-needs-auth-ui` (the read would emit a dangling reference — a missing `AuthGate` import on react, invalid Dart on flutter). A session is bound by `auth: ui` on a frontend deployable, or by `auth: required` on the deployable that renders the ui on the server (Phoenix LiveView). `auth: required` on a frontend, or on a backend embedding an SPA, binds none; a page `requires` gate alone is accepted there and renders no client guard.

## Reactors — the system principal (`currentUser.isSystem`)

An event reactor — a workflow's event-triggered `create(e) by …` starter or an `on(e)` subscription — has no request of its own, so it has no request principal. It runs as the **system principal** (decision [D-REACTOR-SYSTEM-PRINCIPAL](../decisions/D-REACTOR-SYSTEM-PRINCIPAL.md)):

| slot | value |
|---|---|
| `currentUser.isSystem` | `true` (it is `false` on every request principal) |
| every `user { }` claim | the empty value of its type (`""`, `0`, `false`, `[]`, `null`, the zero id) — absent to every gate, never a grant |
| the tenancy claim | the triggering event's tenant — the raising request's in-process; across the outbox relay or a broker, the **event origin** `{tenant, causedBy}` the outbox row / envelope carried (`tenantid` / `causedby`, [`channels.md` § Event origin](../channels.md#event-origin--the-reactors-tenant-across-the-outbox-and-the-broker)) |
| `causedBy` | the originating user's id, kept across hops within one tenant (`causedby`) and dropped on a delivery between tenants — audit and logs only, not a language member, no gate can read it |

A gate admits it only through `currentUser.isSystem`: every claim the gate reads is absent, so a negated claim test (`not currentUser.permissions.contains(…)`) refuses it too (plan fact `systemAdmits`). A gate that should admit a reactor says so:

```ddd
aggregate Order is optimisticallyConcurrent {
  operation finish() requires currentUser.isSystem or currentUser.permissions.contains(permissions.close) {
    done := true
  }
}
workflow closeOrder {
  orderRef: Order id
  create(e: Shipped) by e.order {
    send FinishOrder { id: e.order }   // its handler's gate runs against the system principal
  }
}
```

::: tabs backend
== node
```ts
// ord/close-order.workflow.ts — the reaction binds the principal its sends run as
export async function closeOrderStartShipped(work: Work<StoreCaller>, e: Events.Shipped): Promise<void> {
  const currentUser = work.caller.user;           // the system: `reacting` opened the work
  // …
  await dispatchFinishOrder(work, { id: e.order });
}
// ord/dispatch.ts — the handler evaluates the gate
if (!((currentUser.isSystem === true) || (currentUser.permissions).includes("d.close")))
  throw new ForbiddenError("Forbidden: currentUser.isSystem or currentUser.permissions.contains(permissions.close)");
o.finish();
```
== dotnet
```csharp
// <Context>/Application/Workflows/CloseOrderStartShippedHandler.cs
var currentUser = global::Api.Auth.User.SystemPrincipal(RequestContext.Current?.CurrentUser);
// <Context>/Application/Orders/Commands/FinishOrderHandler.cs
if (!(currentUser.IsSystem || (currentUser.Permissions).Contains("d.close"))) throw new ForbiddenException("…");
```
== java
```java
// <context>/application/OrdEventListener.java — @EventListener, on the publishing thread
var currentUser = User.systemPrincipal(CurrentUserAccessor.currentOrNull());
// <context>/application/OrderService.java
if (!(currentUser.isSystem() || currentUser.permissions().contains("d.close"))) throw new ForbiddenException("…");
```
== python
```python
# app/host/dispatch.py
current_user = system_principal()          # app/platform/auth/user.py
# app/<context>/service.py
if not (current_user.is_system or "d.close" in current_user.permissions):
    raise ForbiddenError("…")
```
== elixir
```elixir
# lib/api/ord/workflows/close_order/start_shipped.ex
current_user = ApiWeb.Platform.Auth.system_principal()
with {:ok, o} <- Api.Ord.get_order(event.order),
     {:ok, _} <- Api.Ord.finish_order(o, %{}, current_user) do
```
::: end

**Row scope.** On node the system principal has every reach: no level or `allow` row rule narrows it, and only the tenant floor bounds it, to the event's tenant. A frame with no tenant therefore reads tenant data only under `ignoring tenantOwned` (every registry row is readable there). A `deny` still applies, and a gate still admits it only through `currentUser.isSystem`.

The request principal is unchanged on the wire: `isSystem` / `causedBy` are optional slots (node), serializer-skipped at their defaults (.NET), extra record components the verifiers never set (java), defaulted dataclass fields (python), and absent map keys (elixir), and every `/auth/me` projects the declared claims only. `isSystem` and `causedBy` are therefore reserved claim names (`loom.user-reserved-field`).

Three diagnostics follow from the rule:

- **`loom.reactor-gate-unsatisfiable`** (warning; an error on a command the reactor sends) — a reactor reaches a `requires` (its own, or the hoisted gate of an operation it calls) that reads `currentUser` and that no data lets the system principal pass (it admits only through `currentUser.isSystem`, every claim being absent). That gate refuses every event with 403. Add the disjunct, call an ungated operation, or move the check onto the command that emits the event. The sent command may be another context's, inside a `with currentTenant` block or not. It is an error too when a command the reactor sends saves a required reference into another context whose `policy { read X requires … }` never admits the system principal: the save checks the row exists by reading it, so it answers that the row is missing. An optional reference or a list may be empty and is not reported.
- **`loom.default-reads-no-user`** (error) — a default that reads a claim (`owner: string = currentUser.id`) would fill in where nobody is signed in: in a command a reactor sends, in a `create` that the command's handler runs, in a contained part that an operation or a `create` it calls builds, or in a row that an observer of its writes appends. The field would be stored empty. Write the value there, or give the default one for the system: `= currentUser.isSystem ? "system" : currentUser.id`. Under `with currentUser = …` the same holds for a claim beyond the id, the role, the permissions and the tenant. A `seed` row writes every field whose default reads `currentUser`.
- **`loom.timer-tenant-read`** (error) — a reactor on a `timerSource` tick reads a `tenantOwned` aggregate. A tick has no originating request, so the system principal has no tenant and the read's tenant filter matches nothing. Make the cross-tenant read explicit — a `find` (or inline `Repo.all`) with `ignoring tenantOwned`. The rule covers every read in the body (`let`, an `if let` source, a called domain service’s read); a read inside `with currentTenant = … { … }` is scoped and allowed.

## Service principals

`user Janitor { role: janitor }` declares a service principal: a named non-human actor. It is a member of every tenant with its catalogue role, implied by the declaration — no membership row is written and no tenant admin can remove it. Its id is derived from the system and principal names, so it is stable across boots and deployables; records name it `service:Janitor`.

`with currentUser = Janitor { … }` runs a block as it, in any workflow or handler body: inside, `currentUser.role` is `janitor` and `currentUser.permissions` are that role's grants. `with currentUser = cause { … }` runs a block as the user whose request raised the event, with their membership role in the frame's tenant (a timer tick, an event delivered from another tenant, and a tenant the cause did not work in, entered with `with currentTenant`, have no cause: the block's principal holds no role and no permission). A cause with no active membership there entered the tenant by a registry rule (`allow on <Registry> when …`), or may no longer enter it: the rule is re-read under the cause's copy (id, home tenant, role, permissions — a rule on any other claim refuses). Still admitted, the block runs with no role and the cause's token permissions; refused, the block fails, and a relayed event lands in the dead letters. Neither changes the operating tenant or `causedBy`, and neither is `isSystem`. So an event raised in a service principal's block has the user who asked as its cause: a listener's `with currentUser = cause` runs as them, not as `Janitor`.

A gate in the block is judged for the block's principal, at the place it stands, and says nothing about the route's caller. The read policy of an aggregate the block reads is one of them, so a service principal needs a `read … requires` line that admits its role. One a service principal can never pass (another role, a permission its role does not grant, a claim it does not carry) is refused when the model is compiled: `loom.service-gate-unsatisfiable`. A save in the block that stores a reference to another context's row reads that row first, as the block's principal, so the row's read policy is one of these gates too; at run time a refused read answers like a missing row (422).

```ddd
roles { clerk grants [ordersRead]  janitor grants [ordersArchive] }
user Janitor { role: janitor }

commandHandler SweepAsJanitor(cmd: SweepJanitor): int {
  with currentUser = Janitor {
    let o = Order.get(cmd.order)
    o.archive()          // requires currentUser.permissions.contains(ordersArchive)
  }
  return 1
}
```

```ts
await asPrincipal(work, { service: "Janitor" }, { site: "Sales:1663" }, async (work) => {
  const orders = new OrderRepository(work);
  const o = await orders.getById(cmd.order);
  await orders.save(await archiveOrder(work, o)); // refused unless the janitor role may archive
});
```

An outbox row stores a [short copy of the caller](../auth.md#the-copy-of-the-caller--principalcopy) (id, role, permissions, tenants). Under `with currentUser = cause` gates are checked against that copy, so any other claim is unknown there and refuses; a `send` whose gate reads one is warned (`loom.reactor-cause-claim`).

Every entry writes one structured `principal-override` log line (principal, site, `causedBy`).

| Situation | Diagnostic |
| --- | --- |
| A setting other than `role`, a missing or repeated `role`, or two principals with one name | `loom.role-service-principal` |
| The role is not in the catalogue | `loom.role-unknown` |
| A `precondition` / `requires` uses an answer picked by `currentUser`: an operation's, or a sent record's | `loom.precondition-caller-answer` |
| A gate in `with currentUser = Janitor { … }` that `janitor` can never pass | `loom.service-gate-unsatisfiable` |
| `with currentUser = X` where `X` is neither `cause` nor a declared principal | `loom.with-provider` |
| `with currentUser` on a frozen backend | `loom.target-frozen-unsupported` |

## Tenancy — `tenancy using <Registry>`

Multi-tenancy is the auth layer's data-partitioning half and shares its principal. A `tenancy using` block in the registry's subdomain names the registry, each backend deployable names the claim with `tenant: user.<claim>`, a context that `has multitenancy` holds tenant data, and every other aggregate is shared data:

```ddd
subdomain Support {
  tenancy using Organization                       // in the subdomain that declares Organization
  context Desk has multitenancy {
    aggregate Ticket { … }                       // tenant data: stamped + filtered by the claim
  }
  context Catalog {
    aggregate Plan { … }                         // shared reference data: no marker
  }
  context Accounts {
    aggregate Organization { }  // the flat tenant registry (the tenancy block marks it)
  }
}
// deployable api { … auth: required  tenant: user.tenantId }
```

`is tenantOwned` splices `tenant: <Registry> id unchecked internal`, an `onCreate` stamp `tenant := currentTenant`, and the filter `this.tenant == currentTenant` — `tenant` is the only field tenancy adds to a row, stored as `tenant_id`. The tenancy block writes `is tenantRegistry` on the flat registry (`unfold` shows it); it adds no field, so a registry row is visible to its own tenant only. `has multitenancy` applies `is tenantOwned` to every aggregate and event of its context; one aggregate or event of another context may be written `is tenantOwned` by hand. An aggregate without `tenantOwned` is shared data, read by every tenant, with no marker (a header takes no shared-data word: `loom.removed-cross-tenant`); a subtype inherits its abstract base's `tenantOwned`.

A `softDeletable` registry closes a tenant by soft-deleting its row: every entry into it then answers 403. Purging a closed tenant's rows and purging old audit entries are generated operator jobs run in the deployable's image, not routes ([`../tenancy.md`](../tenancy.md#closing-a-tenant), node).

The gates: `loom.tenancy-claim-disagreement`, `loom.tenancy-tenant-missing`, `loom.tenancy-claim-type-mismatch`, `loom.tenant-owned-without-tenancy`, `loom.tenant-registry-authored` (`is tenantRegistry` written by hand — the `tenancy using` block writes it), `loom.tenancy-registry-duplicate`, `loom.tenancy-registry-marked` (the registry carries `tenantOwned`, e.g. from a `has multitenancy` context — move it to a context of its own), and `loom.unique-ignoring-invalid` (`unique (…) ignoring tenantOwned` on an aggregate that is not tenant-owned). A `unique (…)` on a tenant-owned aggregate is unique inside each tenant; `ignoring tenantOwned` keeps it global ([`tenancy.md`](../tenancy.md#unique-keys-are-per-tenant)). A seed row on a tenant-owned aggregate must use `seed <dataset> raw { … }`, because the domain create path stamps from a principal a first-boot seeder does not have (`loom.seed-tenant-owned-needs-raw`).

Declaration syntax also appears in [Systems & deployables](02-systems-and-topology.md#tenancy-using-registry); the full design — registry bootstrap, per-backend filters, the flat registry — is [`../tenancy.md`](../tenancy.md).

### `write` — who may write an aggregate

`write <Aggregate> requires <expr>` beside the read gate decides who may write the aggregate at all: it is the leading gate of every create, operation and destroy of it, the derived `update` included (403). Like the read gate it reads only `currentUser` and constants. Under `enforcement: denyByDefault` a write gate is the mutation's gate like any `requires`. A delete is a write: a destroy is admitted by its own `requires` or the write gate, never by the read gate, and row scope still decides which rows it reaches.

```ddd
policy {
  read Product requires true
  write Product requires currentUser.role != intern
}
```

| Situation | Diagnostic |
| --- | --- |
| A second `write X requires` for the same aggregate | `loom.policy-duplicate-target` |
| The gate names no aggregate of the context | `loom.policy-unknown-aggregate` |
| The gate reads anything but `currentUser` and constants | `loom.policy-read-gate-not-current-user` |

### The `with` statement

`with currentTenant = <tenant id> { … }` runs its body in another tenant, in any workflow or handler body — a request frame included. Inside the block filters, stamps, gates, masks, nested calls and sends read the new tenant; the caller stays the caller (nothing becomes the system principal); a block a reaction enters runs as the system and keeps `causedBy` only when that person worked in the tenant entered; an event the block raises in the named tenant on behalf of another tenant reaches it carrying only the system and the sending tenant, never the user. With a membership aggregate, `currentUser.role` inside the block is the caller's membership role in the named tenant, or absent when they are no member there. The value is a tenant id (`o.id` of a registry row, `o.tenant` of a tenant-owned row, a string or an id field). An id with no registry row, or of a closed tenant, answers 403 and stores nothing ([`../tenancy.md`](../tenancy.md#writing-to-a-row-inside-a-tenant-block)). `with currentUser = …` runs a block as another principal ([Service principals](#service-principals)).

```ddd
commandHandler RemindOrgHandler(cmd: RemindOrg): int {
  with currentTenant = cmd.tenant { let reminder = Reminder.create(invoice: "x", note: cmd.note) }
  return 1
}
```

```ts
await inTenant(work, cmd.tenant, { site: "Billing:1877" }, async (work) => {
  const reminders = new ReminderRepository(work);
  const reminder = await newReminder(work, { invoice: "x", note: cmd.note });
  await reminders.insert(reminder);
});
```

An `emit` inside the block crosses tenants only while the two are partners (`x` holds a partner row naming the sender), else 403. From a deployable whose tenancy has no `partnership using` entry it is a compile error (`loom.cross-tenant-emit-unpartnered`). A block entered from no tenant needs no link ([`../tenancy.md`](../tenancy.md#events-between-partner-tenants)).

Every entry writes one structured `tenant-override` log line (provider, value, site, `causedBy`, and whether the frame had a tenant before). In a context that uses the audit store it also leaves an `AuditEntry` of kind `override` in the tenant entered, kept when the block fails ([entries into another tenant](../audit.md#entries-into-another-tenant)). A block that replaces a tenant the frame already has also warns (`loom.with-tenant-override`), unless its body is only emits that cross tenants (each passes the partner check instead); a block in a tenant-less body (a timer tick or a reaction to a shared event) enters a tenant from a frame that has none, so it is audited and not warned. `as tenant o { … }` is refused (`loom.removed-as-tenant`).

| Situation | Diagnostic |
| --- | --- |
| `with` over a provider other than `currentTenant` or `currentUser`, or `with currentUser =` a value that is neither `cause` nor a declared `user X` | `loom.with-provider` |
| `with` outside a workflow or handler body, other than `with currentTenant` around the emits of an aggregate operation | `loom.with-placement` |
| an aggregate operation's `with currentTenant` block holding anything but `emit`, or on an aggregate whose save cannot check it (event-sourced, document or embedded rows, `persistence: mikroorm`) — [Events between partner tenants](../tenancy.md#events-between-partner-tenants) | `loom.with-operation` |
| `with currentTenant` in a system with no tenancy | `loom.with-tenant-without-tenancy` |
| `with currentTenant` in a deployable that does not host the tenant registry | `loom.tenancy-registry-remote-unsupported` |
| The value is not a tenant id | `loom.with-tenant-value` |
| The block replaces a tenant the frame has (warning); where the caller names the tenant, the message says which gate holds there | `loom.with-tenant-override` |
| `with` on a frozen backend | `loom.target-frozen-unsupported` |

### Tenant-less bodies

An event that carries `tenantOwned` — written `event X is tenantOwned { … }`, or applied by its context's `has multitenancy` — is a tenant event: it carries the tenant of the row it is raised on, else the raiser's. Every other event is shared (tenant-less) and carries no tenant. A reaction to a timer tick or to a shared event is a **tenant-less body**: it runs as the system principal with no tenant, so it does tenant work — create a tenant-owned row, raise a tenant event, send — only inside a tenant scope block. Inside `with currentTenant = x { … }` the body runs as the system principal in tenant `x`: a registry row's id is its own tenant, a tenant-owned row (read under `ignoring tenantOwned`) carries its `tenantId`. What the block creates or changes is saved at its end, inside that tenant.

```ddd
event NightTick { at: datetime }   // shared: carries no tenant
workflow nightly {
  on(t: NightTick) {
    let owing = Invoice.all(Owing) ignoring tenantOwned
    for o in owing {
      with currentTenant = o.tenant { send CreateReminder { invoice: o.number } }
    }
  }
}
```

A job for every tenant loops over the registry itself, `for o in Org.all()`. The platform reads the open tenants (a closed one is skipped) page by page, so the registry may sit in another context of the same deployable, and `o` has its `id` and nothing else. The loop is part of the reaction's one transaction ([A job for every tenant](../tenancy.md#a-job-for-every-tenant)):

```ddd
workflow closeDay {
  on(t: NightTick) {
    for o in Org.all() {
      with currentTenant = o.id { send Ledger.CloseDay { day: t.at } }
    }
  }
}
```

A shared event is raised only by its timer, a shared aggregate (an operation, or an observer of it), or a reaction to another shared event (a timer's tick is one), and never inside a `with currentTenant` block. A ui listens to one as to any other event, over a `delivery: broadcast` channel ([15 · Live events](15-ui-pages-structure.md#live-events--on-contextevent)). A timer's tick is always shared: a timer fires with no tenant.

| Situation | Diagnostic |
| --- | --- |
| A tenant-less body creates a tenant-owned row, raises a tenant event or sends a command that is not limited to shared data outside a `with currentTenant` block (`#create` / `#emit` / `#send`), or — reacting to a shared event — reads a tenant-owned aggregate without `ignoring tenantOwned` (`#read`) | `loom.tenantless-tenant-work` |
| `for o in Org.all()` in a body that runs in a caller's tenant | `loom.tenant-loop-placement` |
| The body of `for o in Org.all()` reads anything but `o.id` | `loom.tenant-loop-field` |
| A deployable runs `for o in Org.all()` without hosting the registry | `loom.tenancy-registry-remote-unsupported` |
| `as tenant o { … }` (removed; write the `with` form) | `loom.removed-as-tenant` |
| A `timerSource`'s `for:` event carries a tenant (a timer fires with none: declare the tick tenant-less) | `loom.timer-event-tenant` |
| A shared (tenant-less) event raised from any other body, or inside a `with currentTenant` block | `loom.cross-tenant-event-raised` |
| A ui listening to a shared (tenant-less) event that is not `published`, or that carries a masked field | `loom.cross-tenant-event-ui` |

## `sensitive(...)` — field tagging

A property carries `sensitive(tag, …)` (`pii`/`phi`/`cred`/`audit` by convention — any identifier that is not a keyword; multiple tags allowed) to declare it holds protected data. The tag redacts the auto-generated `inspect` form: the field prints as `<redacted>` in structural stringification, so it never lands in a log line or stack dump. It does not redact the wire, so a field a read serves must also say who reads it: `mask unless <predicate>` (redacted for every caller the predicate does not admit), or `internal` / `secret` (never served). A served tagged field with none of the three is `loom.sensitive-served-unmasked`, at every depth: in a contained part, and in a value object, where the field that holds the object can carry the protection too. A served value computed from an `internal` tagged field is refused too, unless a mask covers it ([domain modeling](03-domain-modeling.md#a-value-computed-from-a-sensitive-field)). The tag follows a copied value: a field that takes a tagged value, or one computed from it, declares the same tag (`loom.sensitive-copy-untagged`; [domain modeling](03-domain-modeling.md#the-tag-follows-a-copied-value)). Every tag is a category the field's subdomain declares in its catalogue, `subdomain HR { sensitivity { pii, phi } … }` (blocks merge); an undeclared tag is `loom.sensitive-tag-unknown`. It does not say whose data the field is ([domain modeling](03-domain-modeling.md#sensitive)). A tagged value never reaches a log line or a span. The audit trail records it in clear, behind `policy { read AuditEntry requires … }`. A workflow routed by a tagged value — its routing key is logged — is `loom.sensitive-flow`.

The rule covers every row a caller can be shown, not only an aggregate's:

| Tagged field of | What to declare |
|---|---|
| an aggregate, a contained part, a folded projection | `mask unless …`, `internal` or `secret` |
| an event that is pushed to browsers, read from its stream, or read as a dead letter | `internal`: folds, reactions and other deployables still get the field, and all three leave it out. `mask unless …` shows it to the callers it admits in the stream and in a dead letter, never in a push. An event none of the three shows needs nothing |
| a workflow's state | `internal` or `secret`: its reads apply no mask |
| a query-time projection | the tag on the column, and `mask unless …` on the field it reads: the column is redacted with it. A column read from a field with no mask is left out |
| a record or value object a handler, a workflow or an operation answers with | nothing: a record takes no `mask unless`, `internal` or `secret`, and a gate on the handler does not count as one. Leave the field out, or answer the aggregate that masks it |

```ddd
subdomain Support {
  sensitivity { pii }
  context Desk has handlers {
    aggregate Ticket is optimisticallyConcurrent {
      subject: string
      internal ssn: string? sensitive(pii)
    }
  }
}
```

::: tabs backend
== node
```ts
// <context>/ticket.ts — auto-generated inspect; ssn is redacted, subject is not
get inspect(): string { return `Ticket(id: ${this._id}, subject: '${this._subject}', ssn: <redacted>, …)`; }
```
== elixir
```elixir
# lib/api_elixir/support/ticket.ex
string("Ticket(" <> "id: " <> to_string(record.id) <> ", " <> "subject: " <> "'" <> record.subject <> "'"
  <> ", " <> "ssn: " <> "<redacted>" <> # …
)
```
::: end

> All five backends emit the same redaction in their auto-`inspect`; a user-supplied `inspect` derived opts out and is rendered verbatim. Same rule as [reserved `inspect`](07-invariants-derived-functions.md#reserved-display-and-inspect).

## Errors

| Situation | Diagnostic |
| --- | --- |
| `auth { … }` block without a `user` block | `loom.auth-without-user` |
| `auth: required` deployable but no `user` block | `loom.auth-no-user-block` |
| `auth: required` + a `user` block but no `auth` block | `loom.auth-block-required` |
| Two `auth` blocks / two `user` blocks / two fields same name | `loom.duplicate-auth-block` / `loom.duplicate-user-block` / `loom.user-duplicate-field` |
| Unknown `provider:` / no `provider:` and no issuer / no `provider:` and no `clientId` / unknown `claims:` target | `loom.auth-unknown-provider` / `loom.auth-missing-issuer` / `loom.auth-missing-client-id` / `loom.auth-unknown-claim-field` |
| a field of a single value reads a claim that is always a list / is usually one (warning) | `loom.auth-claim-is-list` / `loom.auth-claim-may-be-list` |
| `provider: google`: a server cannot check its access tokens | `loom.auth-provider-unsupported` |
| `audienceClaim:` that is empty or holds a space | `loom.auth-audience-claim-invalid` |
| a frontend of an `auth: required` backend without `auth: ui` (warning) | `loom.auth-ui-missing` |
| `auth: ui` on a backend / at an open target / on an unsupported framework | `loom.auth-ui-misplaced` / `loom.auth-ui-target-open` / `loom.auth-ui-unsupported-framework` |
| Two permissions same name in one subdomain | `loom.duplicate-permission` |
| `permissions.X` undeclared (or used outside any subdomain) | `loom.unknown-permission` |
| `implies` targets itself / an undeclared name | `loom.permission-implies-self` / `loom.permission-implies-unknown` |
| Policy function: bad arity / non-`bool` return / reference cycle | `loom.policy-fn-arity` / `loom.policy-fn-return-type` / `loom.policy-fn-cycle` |
| `policy { … }` rule problems (unknown target, non-tenant-owned, duplicate, dead allow) | `loom.policy-unknown-aggregate`, `loom.policy-deny-unknown-aggregate`, `loom.policy-target-not-tenant-owned`, `loom.policy-duplicate-target`, `loom.policy-deny-duplicate`, `loom.policy-deny-shadows-allow` |
| `mask unless` references a row field / an unsupported backend / a projection source | `loom.field-mask-not-current-user` / `loom.field-mask-unsupported` / `loom.mask-flow` |
| `currentUser` in an invariant / derived / function body | `loom.currentuser-not-in-request-scope` |
| `currentUser` read untested on a public page, or in a component or frame it has on screen | `loom.current-user-may-be-absent` |
| `currentUser` read untested on a route answered without sign-in (`requires true`) | `loom.currentuser-not-in-request-scope` |
| A read gate (policy `read` / projection / workflow header) references a row field | `loom.policy-read-gate-not-current-user` / `loom.projection-gate-not-current-user` / `loom.workflow-gate-not-current-user` |
| Workflow body calls a `currentUser`-bound find | `loom.workflow-currentuser-find` |
| Ungated client-reachable surface under `denyByDefault` / ungated change history | `loom.default-deny-ungated` / `loom.audit-history-ungated` |
| A gate or a principal stamp on a deployable without auth | `loom.guard-principal-without-auth` / `loom.stamp-principal-without-auth` |
| A page reads `currentUser` on a deployable with no session binding | `loom.current-user-needs-auth-ui` |
| Tenancy registry / claim-type problems | `loom.tenancy-*`, `loom.tenant-owned-*`, `loom.tenant-registry-authored`, `loom.removed-cross-tenant`, `loom.unique-ignoring-invalid` |

See [`../auth.md`](../auth.md) for the per-backend file layouts, the OIDC handshake route table, PKCE + refresh rotation, the bypass list, and the `auth: ui` frontend gate; [`../tenancy.md`](../tenancy.md) for the full multi-tenancy design.
