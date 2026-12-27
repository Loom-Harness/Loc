// Realtime SSE consumption — Flutter (Dart/Riverpod) frontend (channels.md
// Part I).
//
// One subscription against `/realtime/events` and a transient `SnackBar` per
// `toast(…)`.  A `refetch(<Agg>)` invalidates the page's read provider; the frozen
// target renders no page that reads, so there is none to invalidate here.
//
// The assertions pin the TRANSPORT, a conditional import: the browser's own
// `EventSource` on the web (`package:http`'s browser client is XHR-backed and
// buffers the whole body, so a never-ending stream never yields a frame) and a
// line parser over a streamed `package:http` response natively.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const SYS = (backend = "node") => `
system RtFlutterShop {
  subdomain Shipping {
    context Fulfillment has handlers {
      aggregate Order { customerId: string  status: string  total: int }

      published event OrderPlaced { order: Order id, at: datetime }

      channel Lifecycle {
        carries: OrderPlaced
        delivery: broadcast
        retention: ephemeral
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Fulfillment, kind: state, use: primary }
  api FulfillmentApi has routes(of: Shipping)
  ui WebApp {
    on Fulfillment.OrderPlaced(e) { toast("Order " + e.order + " placed") }
    page Home {
      route: "/"
      body: Stack {
        Heading { "Orders", level: 1 }
      }
    }
  }
  deployable backend {
    platform: ${platformSource(backend)}
    contexts: [Fulfillment]
    serves: FulfillmentApi
    dataSources: [st]
    port: 3000
  }
  deployable webApp {
    platform: flutter
    targets: backend
    ui: WebApp
    port: 3001
  }
}`;

const gen = (backend?: string) => generateSystemFiles(SYS(backend));

describe("flutter realtime — the subscription", () => {
  it("mounts one subscription for as long as the app runs", async () => {
    const dart = (await gen()).get("web_app/lib/realtime.dart")!;
    expect(dart).toContain("const List<String> realtimeEvents = <String>['OrderPlaced'];");
    expect(dart).toContain("class AppRealtime extends ConsumerStatefulWidget {");
    expect(dart).toContain(
      "_subscription = eventSource(apiUri('/realtime/events'), realtimeEvents)",
    );
    expect(dart).toContain("_subscription?.cancel();");
  });

  it("toasts the message subset, reading the payload defensively", async () => {
    const dart = (await gen()).get("web_app/lib/realtime.dart")!;
    expect(dart).toContain("case 'OrderPlaced':");
    // A chain needs the null-aware index (`?[]`), and the `?? ''` fallback stands at
    // every depth: bare interpolation of a missing key would print the literal
    // text "null" into user-visible toast copy.
    expect(dart).toContain("_toast('Order ' + '${payload['order'] ?? ''}' + ' placed');");
    // An undecodable frame degrades to an empty map — it never tears the
    // subscription down.
    expect(dart).toContain("Map<String, dynamic> payload = const <String, dynamic>{};");
    expect(dart).toContain("} catch (_) {}");
    expect(dart).toContain(
      "ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(message)));",
    );
  });

  it("rides MaterialApp.builder so a toast has a ScaffoldMessenger ancestor", async () => {
    const main = (await gen()).get("web_app/lib/main.dart")!;
    expect(main).toContain("import 'realtime.dart';");
    expect(main).toContain("builder: (context, child) =>");
    expect(main).toContain("AppRealtime(child: child ?? const SizedBox.shrink()),");
  });
});

describe("flutter realtime — the transport", () => {
  it("picks the implementation by compile-time conditional import", async () => {
    const out = await gen();
    expect(out.get("web_app/lib/realtime_source.dart")!).toContain(
      "export 'realtime_source_io.dart'\n    if (dart.library.js_interop) 'realtime_source_web.dart';",
    );
    // One event record both halves produce.
    expect(out.get("web_app/lib/realtime_event.dart")!).toContain("class ServerEvent {");
  });

  it("web uses the browser's own EventSource", async () => {
    const dart = (await gen()).get("web_app/lib/realtime_source_web.dart")!;
    expect(dart).toContain("import 'package:web/web.dart' as web;");
    // Both arms of the credential branch (D-FLUTTER-BEARER): the bare
    // `EventSource` an `auth: none` app builds, and the credentialed one that
    // carries the HttpOnly `session` cookie.  The IO half takes a `bearer`
    // instead, since a cookie cannot exist natively.
    expect(dart).toContain(": web.EventSource(uri.toString());");
    expect(dart).toContain(
      "web.EventSource(uri.toString(), web.EventSourceInit(withCredentials: true))",
    );
    expect(dart).toContain("es.addEventListener(");
    expect(dart).toContain("source?.close();");
  });

  it("native parses SSE frames off a streamed package:http response", async () => {
    const dart = (await gen()).get("web_app/lib/realtime_source_io.dart")!;
    expect(dart).toContain("..headers['Accept'] = 'text/event-stream';");
    expect(dart).toContain(
      "response.stream.transform(utf8.decoder).transform(const LineSplitter())",
    );
    expect(dart).toContain("} else if (line.startsWith('event:')) {");
    expect(dart).toContain("if (data.isNotEmpty) yield ServerEvent(type, data.toString());");
    expect(dart).toContain("client.close();");
  });

  it("pulls package:web only when a handler exists", async () => {
    expect((await gen()).get("web_app/pubspec.yaml")!).toContain("web: ^1.0.0");
  });
});

describe("flutter realtime — the emission gate", () => {
  // The emitter gates on BOTH halves (`index.ts`): this ui declares `on
  // <channel>.<Event>` handlers AND the serving deployable actually streams
  // `GET /realtime/events`.  The SECOND half no longer has a reachable case —
  // all five backends serve the wire (elixir joined last, with
  // `vanilla/realtime-emit.ts`), and the only non-serving platforms are the
  // frontends, which a `targets:` clause cannot name (`loom.frontend-targets-
  // frontend`).  So what is drivable from a valid model is the FIRST half.
  it("emits nothing for a ui with no live-event handler", async () => {
    const out = await generateSystemFiles(SYS().replace(/^\s*on \w+\.OrderPlaced.*$/m, ""));
    expect(out.has("web_app/lib/realtime.dart")).toBe(false);
    expect(out.has("web_app/lib/realtime_source.dart")).toBe(false);
    expect(out.get("web_app/pubspec.yaml")!).not.toContain("web: ^1.0.0");
    expect(out.get("web_app/lib/main.dart")!).not.toContain("AppRealtime");
  });
});
