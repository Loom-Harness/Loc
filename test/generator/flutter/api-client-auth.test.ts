// Gate for D-FLUTTER-BEARER (docs/decisions).
// Flutter's authenticated http client + the native bearer rule, under
// **D-FLUTTER-BEARER**.  Every request of an `auth: ui` app goes through one
// credentialed client; the realtime stream inherits its credential.
//
// Two credentials, one per surface, because they genuinely differ: the web
// build sends the HttpOnly `session` cookie every other frontend sends; the
// native build cannot hold one and sends `Authorization: Bearer` from the
// app's own OIDC client.
//
// `flutter analyze` alone does not reach the WEB half of the conditional import
// (`BrowserClient`); only `flutter build web` compiles it.

import { describe, expect, it } from "vitest";
import { realtimeStreamCredential } from "../../../src/ir/util/realtime-rooms.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

function system(authed: boolean): string {
  return `
system Secure {
  api A has routes(of: D)
  ${
    authed
      ? `user { sub: string  email: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") }
    claims: { email: "email" }
  }`
      : ""
  }
  subdomain D { context C has handlers {
    aggregate Order has crud { code: string  operation approve() { } }
    published event OrderPlaced { code: string }
    channel live { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui App {
    framework: flutter
    on C.OrderPlaced(e) { toast(e.code) }
    page Home {
      route: "/"
      body: Stack {
        Heading { "Orders", level: 1 }
      }
    }
  }
  deployable api1 { platform: node contexts: [C] dataSources: [st] serves: A port: 8081${authed ? "\n    auth: required" : ""} }
  deployable app { platform: flutter targets: api1 ui: App port: 3006${authed ? "\n    auth: ui" : ""} }
}`;
}

async function emit(authed: boolean): Promise<Map<string, string>> {
  const files = await generateSystemFiles(system(authed));
  const out = new Map<string, string>();
  for (const [k, v] of files) if (k.startsWith("app/")) out.set(k.slice("app/".length), v);
  return out;
}

describe("flutter api client — the credential (D-FLUTTER-BEARER)", () => {
  it("emits the drop-in facade and BOTH conditional-import halves when gated", async () => {
    const files = await emit(true);
    for (const f of [
      "lib/api_client.dart",
      "lib/api_client_web.dart",
      "lib/api_client_io.dart",
      "lib/bearer_token.dart",
    ]) {
      expect(files.has(f), `${f} not emitted`).toBe(true);
    }
    const facade = files.get("lib/api_client.dart")!;
    // A DROP-IN: re-export everything but the top-level request functions, then
    // redefine those over one shared client.  That is what lets every call site
    // stay `http.get(apiUri(…))` while the credential is decided in one place.
    expect(facade).toContain("export 'package:http/http.dart'");
    expect(facade).toContain("hide get, post, put, patch, delete, head, read, readBytes;");
    expect(facade).toContain(
      "import 'api_client_io.dart' if (dart.library.js_interop) 'api_client_web.dart';",
    );
    // The fixture renders translated text, so the shared client also stamps the
    // active locale on every request (`Accept-Language`).
    expect(facade).toContain("final http.Client httpClient = _LocaleClient(apiClient());");
    expect(facade).toContain("request.headers['Accept-Language'] = activeLocale();");
    for (const verb of ["get", "post", "put", "patch", "delete", "head"]) {
      expect(facade, `${verb} not redefined`).toContain(`httpClient.${verb}(url`);
    }
  });

  it("web sends the session cookie; native sends a bearer", async () => {
    const files = await emit(true);
    expect(files.get("lib/api_client_web.dart")).toContain(
      "http.Client apiClient() => BrowserClient()..withCredentials = true;",
    );
    const io = files.get("lib/api_client_io.dart")!;
    expect(io).toContain("class _BearerClient extends http.BaseClient");
    expect(io).toContain("request.headers['Authorization'] = 'Bearer $token';");
    // A BaseClient wrapper, not per-call headers — so a call site cannot forget.
    expect(io).toContain("Future<http.StreamedResponse> send(http.BaseRequest request)");
  });

  it("EVERY api-calling library imports the credentialed drop-in", async () => {
    const files = await emit(true);
    // The `/auth/me` probe is the shell's own api caller.
    for (const f of ["lib/auth.dart"]) {
      expect(files.get(f), `${f} missing`).toBeDefined();
      expect(files.get(f)!, `${f} still imports package:http directly`).toContain(
        "import 'api_client.dart' as http;",
      );
      expect(files.get(f)!).not.toContain("import 'package:http/http.dart' as http;");
    }
  });

  it("the realtime stream inherits it — cookie on web, bearer on native", async () => {
    const files = await emit(true);
    const rt = files.get("lib/realtime.dart")!;
    expect(rt).toContain("import 'bearer_token.dart';");
    expect(rt).toContain("withCredentials: true, bearer: bearerToken");
    expect(files.get("lib/realtime_source_web.dart")!).toContain(
      "web.EventSource(uri.toString(), web.EventSourceInit(withCredentials: true))",
    );
    expect(files.get("lib/realtime_source_io.dart")!).toContain(
      "request.headers['Authorization'] = 'Bearer $bearer';",
    );
  });

  it("an `auth: none` app carries NO credential — only the active locale rides its client", async () => {
    const files = await emit(false);
    // The credential halves never exist without `auth: ui`…
    for (const f of [
      "lib/api_client_web.dart",
      "lib/api_client_io.dart",
      "lib/bearer_token.dart",
    ]) {
      expect(files.has(f), `${f} emitted for an auth: none app`).toBe(false);
    }
    // …but the fixture renders translated text, so the locale-only drop-in
    // stamps `Accept-Language` over a plain client: no cookie, no bearer.
    const facade = files.get("lib/api_client.dart")!;
    expect(facade).toContain("final http.Client httpClient = _LocaleClient(http.Client());");
    expect(facade).not.toContain("apiClient");
    expect(facade).not.toContain("bearer_token");
    expect(facade).not.toContain("withCredentials");
    const rt = files.get("lib/realtime.dart")!;
    expect(rt).toContain("eventSource(apiUri('/realtime/events'), realtimeEvents)");
    expect(rt).not.toContain("withCredentials");
    expect(rt).not.toContain("bearer_token");
  });

  it("ONE predicate decides it — `realtimeStreamCredential` keys on the platform", async () => {
    const user = { sub: "string" };
    // The flutter answer is its own value, so the api client and the stream
    // cannot disagree about whether (or how) the app authenticates.
    expect(
      realtimeStreamCredential(
        { auth: { ui: true }, platform: "flutter" },
        { auth: { required: true } },
        user,
      ),
    ).toBe("cookie-web-bearer-native");
    // Every other frontend is browser-only and keeps the cookie.
    expect(
      realtimeStreamCredential(
        { auth: { ui: true }, platform: "web" },
        { auth: { required: true } },
        user,
      ),
    ).toBe("session-cookie");
    // The GATE is unchanged: all three conditions still have to hold.
    expect(
      realtimeStreamCredential(
        { auth: { ui: true }, platform: "flutter" },
        { auth: { required: false } },
        user,
      ),
    ).toBe("none");
    expect(
      realtimeStreamCredential(
        { auth: { ui: false }, platform: "flutter" },
        { auth: { required: true } },
        user,
      ),
    ).toBe("none");
    expect(
      realtimeStreamCredential(
        { auth: { ui: true }, platform: "flutter" },
        { auth: { required: true } },
        undefined,
      ),
    ).toBe("none");
  });
});
