// Synthesise the iframe document for the React preview.
//
// The output is handed to the sandbox stub (`public/sandbox/index.html`)
// over `postMessage` and rendered in place via `document.write`, so the
// document keeps a real URL on `SANDBOX_ORIGIN` — history/pushState and
// the URL parser all behave normally, and BrowserRouter is unchanged.
//
// The generated bundle's API base is `window.__APP_API_BASE__`
// (an absolute path under the stub's directory, e.g.
// `<base>/sandbox/runtime`).  An inline `fetch` shim installed here
// intercepts requests under that prefix and forwards them over the
// `MessagePort` the stub stashed on `window.__LOOM_PORT__`; every
// other fetch (Tailwind CDN, vendor chunks) falls through to the
// real `fetch`.  This replaces the old Service-Worker interception.
//
// When the bundle externalised a prebuilt design-pack vendor, the
// app's bare imports (`react`, `react-dom`, `@mantine/core`, …) are
// satisfied by a `<script type="importmap">` pointing at the vendor
// chunks, so every component shares one React instance.  A
// self-contained bundle inlines its deps and needs no importmap.

import { API_BASE_PATH } from "../../../src/util/api-base.js";

// Inline runtime `fetch` bridge.  Classic script so it runs
// synchronously during parse — before the bundle module fetches —
// and reads the port the stub left on `window.__LOOM_PORT__`.  Kept
// dependency-free and ES5-ish since it executes inside the generated
// app's document.
const RUNTIME_FETCH_SHIM = `
(function () {
  var port = window.__LOOM_PORT__;
  if (!port) return;
  var nextId = 1;
  var pending = Object.create(null);
  // In-flight runtime-request tracker — the test driver's
  // waitForLoadState("networkidle") polls this so a post-mutation
  // react-query refetch lands before the test reads the DOM.
  var net = window.__LOOM_NET__ || (window.__LOOM_NET__ = { inflight: 0, last: Date.now() });
  function netStart() { net.inflight++; net.last = Date.now(); }
  function netEnd() { net.inflight--; net.last = Date.now(); }
  port.onmessage = function (ev) {
    var r = ev.data;
    if (!r || typeof r.rid !== "number") return;
    // The port multiplexes other channels (driver ops are tagged
    // kind:"driver", reload kind:"reload").  Fetch replies carry no kind;
    // ignore tagged messages so a driver request's rid — a separate
    // counter — can't collide with an in-flight fetch's pending slot.
    if (r.kind) return;
    var slot = pending[r.rid];
    if (!slot) return;
    delete pending[r.rid];
    slot(r);
  };
  var realFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    // Strip the runtime forwarding root (NOT the SPA's API base): the
    // backend mounts domain routes under \`/api\`, so the \`/api\` segment
    // must survive into routePath and reach the in-worker app.  Falls
    // back to __APP_API_BASE__ for older hosts that set only that.
    var apiBase = window.__LOOM_RUNTIME_BASE__ || window.__APP_API_BASE__;
    var req;
    try { req = new Request(input, init); }
    catch (e) { return realFetch ? realFetch(input, init) : Promise.reject(e); }
    var u;
    try { u = new URL(req.url, document.baseURI); }
    catch (e) { return realFetch ? realFetch(input, init) : Promise.reject(e); }
    // A presigned S3 URL (\`*.amazonaws.com\` + \`X-Amz-Credential\`) is answered
    // by the playground's object store, not the internet: the bytes ride the
    // port to the main thread, which hands them to the infra worker.
    if (/\\.amazonaws\\.com$/.test(u.hostname) && /\\/s3\\/aws4_request/.test(u.searchParams.get("X-Amz-Credential") || "")) {
      return req.arrayBuffer().then(function (buf) {
        var hdrs = {};
        req.headers.forEach(function (v, k) { hdrs[k] = v; });
        var rid = nextId++;
        return new Promise(function (resolve) {
          netStart();
          pending[rid] = function (reply) {
            netEnd();
            if (!reply.ok) { resolve(new Response((reply.message || "Object store error") + "\\n", { status: 502 })); return; }
            var nb = reply.status === 204 || reply.status === 205 || reply.status === 304;
            resolve(new Response(nb ? null : reply.body, { status: reply.status, headers: reply.headers }));
          };
          port.postMessage({ kind: "infra-http", rid: rid, service: "s3", method: req.method, url: u.href, headers: hdrs, body: new Uint8Array(buf) });
        });
      });
    }
    if (!apiBase || u.pathname.indexOf(apiBase) !== 0) {
      return realFetch ? realFetch(input, init) : Promise.reject(new Error("fetch unavailable"));
    }
    var routePath = u.pathname.slice(apiBase.length) + u.search;
    if (routePath.charAt(0) !== "/") routePath = "/" + routePath;
    return req.text().then(function (bodyText) {
      var headers = {};
      req.headers.forEach(function (v, k) { headers[k] = v; });
      var rid = nextId++;
      return new Promise(function (resolve) {
        netStart();
        var timer = setTimeout(function () {
          delete pending[rid];
          netEnd();
          resolve(new Response("Runtime timeout.\\n", { status: 504 }));
        }, 30000);
        pending[rid] = function (reply) {
          clearTimeout(timer);
          netEnd();
          if (reply.ok) {
            var nullBody = reply.status === 204 || reply.status === 205 || reply.status === 304;
            resolve(new Response(nullBody ? null : reply.body, {
              status: reply.status, statusText: reply.statusText, headers: reply.headers
            }));
          } else {
            resolve(new Response((reply.message || "Runtime error") + "\\n", { status: 500 }));
          }
        };
        port.postMessage({
          kind: "runtime", rid: rid, method: req.method,
          url: routePath, headers: headers, body: bodyText === "" ? null : bodyText
        });
      });
    });
  };
})();
`.trim();

// Console + error bridge.  Classic script so it runs synchronously in
// <head> before the bundle module evaluates — patches `console.*` and
// installs uncaught-error / unhandled-rejection listeners, forwarding
// each over the SAME `window.__LOOM_PORT__` the fetch shim uses (as
// `{ kind: "console" | "error", level, text }`).  The parent bridge
// pipes these into the playground's "App" log stream so the generated
// frontend's logs and crashes are visible without opening DevTools on
// the (cross-origin) sandbox.  Dependency-free / ES5-ish like the other
// inline scripts.
const CONSOLE_BRIDGE = `
(function () {
  var port = window.__LOOM_PORT__;
  if (!port) return;
  function fmt(a) {
    if (typeof a === "string") return a;
    if (a instanceof Error) return a.stack || a.message;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }
  var levels = ["log", "info", "warn", "error", "debug"];
  for (var i = 0; i < levels.length; i++) {
    (function (level) {
      var original = console[level];
      console[level] = function () {
        var args = Array.prototype.slice.call(arguments);
        try {
          port.postMessage({ kind: "console", level: level, text: args.map(fmt).join(" ") });
        } catch (e) {}
        if (original) original.apply(console, args);
      };
    })(levels[i]);
  }
  window.addEventListener("error", function (e) {
    var text = (e.error && e.error.stack) || e.message || "Uncaught error";
    try { port.postMessage({ kind: "error", level: "error", text: text }); } catch (err) {}
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    var text = "Unhandled rejection: " + ((r && r.stack) || (r && r.message) || String(r));
    try { port.postMessage({ kind: "error", level: "error", text: text }); } catch (err) {}
  });
})();
`.trim();

interface MakePreviewArgs {
  js: string;
  css?: string;
  /** Versions harvested from the generator's package.json.  Carried
   *  as bundle metadata (and part of the preview's cache key); the
   *  importmap itself comes from `vendorImportmap`. */
  versions?: Record<string, string>;
  /** C2: when the bundle externalised a prebuilt design-pack vendor,
   *  this importmap (bare spec → origin-absolute vendor chunk url)
   *  supplies react/@mantine/… to the iframe.  When set it REPLACES
   *  the version-derived react/react-dom map — the externalised app
   *  bundle resolves every bare import through it.  Absent → the
   *  bundle is self-contained and the version map applies. */
  vendorImportmap?: Record<string, string>;
  /** C2: origin-absolute url of the prebuilt vendor.css to link. */
  vendorCssUrl?: string;
  /** Basename for the app — the sandbox stub's directory, no trailing
   *  slash, e.g. `/loc/playground/sandbox` on GH Pages.  The
   *  generated `main.tsx` reads this as `window.__APP_BASENAME__`
   *  and passes it to `<BrowserRouter basename>`, so route
   *  resolution works under the iframe's deploy path.  When
   *  unset, the bundle falls back to BrowserRouter's default
   *  (root). */
  sandboxBase?: string;
  /** The app route the document opens at; the app's root when absent. */
  path?: string;
  /** Origin-absolute url of the prebuilt sandbox UI-test driver module
   *  (public/sandbox/driver.js). When set, it is loaded as a module so
   *  serveDriverOps can attach to the bridge port and answer UI test ops
   *  against the sandbox document. Omitted in contexts that don't run UI
   *  tests. */
  driverUrl?: string;
}

const ESCAPE_END_SCRIPT = (s: string): string => s.replace(/<\/script/gi, "<\\/script");

// In-place reload controller.  Classic script (runs after the inline
// fetch shim in <head>, so the bridge port has already been started)
// that listens on the SAME `window.__LOOM_PORT__` for `loom-reload`
// messages the parent pushes after a rebuild.  On reload it swaps in
// the new bundle WITHOUT re-writing the document: the page shell,
// importmap, CSS link and — crucially — the current route (history)
// all survive, so the preview feels like an always-on app quietly
// refreshing rather than a full reload.
//
// `loom-reload` carries no `rid`, so the fetch shim's `port.onmessage`
// (which only handles numeric-rid runtime replies) ignores it; this
// listener only handles `kind === "reload"`.
//
// Note: re-importing the new bundle creates a fresh React root on a
// fresh `#root` node (avoids React's "createRoot on a container that
// already has a root" warning).  The previous bundle's root is left
// detached — component-local state does not survive a reload; only a
// full Fast-Refresh integration (deliberately out of scope) would
// preserve it.
const RELOAD_CONTROLLER = `
(function () {
  var port = window.__LOOM_PORT__;
  if (!port) return;
  var currentBlobUrl = null;
  function swapCss(css) {
    var el = document.getElementById("loom-css");
    if (!el) {
      el = document.createElement("style");
      el.id = "loom-css";
      document.head.appendChild(el);
    }
    el.textContent = css;
  }
  function mount(js) {
    var old = document.getElementById("root");
    var fresh = document.createElement("div");
    fresh.id = "root";
    if (old && old.parentNode) old.parentNode.replaceChild(fresh, old);
    else document.body.appendChild(fresh);
    if (currentBlobUrl) { try { URL.revokeObjectURL(currentBlobUrl); } catch (e) {} }
    var blob = new Blob([js], { type: "text/javascript" });
    currentBlobUrl = URL.createObjectURL(blob);
    var s = document.createElement("script");
    s.type = "module";
    s.src = currentBlobUrl;
    document.body.appendChild(s);
  }
  port.addEventListener("message", function (ev) {
    var r = ev.data;
    if (!r || r.kind !== "reload") return;
    if (typeof r.css === "string") swapCss(r.css);
    mount(r.js);
  });
})();
`.trim();

// Sign-in / sign-out navigation.  The generated `auth: ui` app signs in by
// navigating to the backend's `/api/auth/login` (and out via `/logout`); in the
// preview that URL is under the runtime base, which no server serves.  The
// Navigation API's `navigate` event names the destination of a
// `location.href = …` before the document unloads, so the controller cancels
// it and hands the backend path to the parent, which follows the redirect
// chain (`auth-navigation.ts`).  The identity provider's login page is
// rendered here, on the parent's `login` message: one button per persona of
// the dev realm.  When the chain lands on the app, the parent starts a new
// document there, as a browser would.  A reload is handed over the same way
// (`restart`): this document was written over the bridge, so its URL has
// nothing to load.  Without the Navigation
// API (a browser that lacks it) the navigation proceeds and fails like any
// other request to an unserved URL.
const AUTH_NAVIGATION_CONTROLLER = `
(function () {
  var port = window.__LOOM_PORT__;
  if (!port) return;
  var runtimeBase = window.__LOOM_RUNTIME_BASE__;
  if (window.navigation && runtimeBase) {
    window.navigation.addEventListener("navigate", function (e) {
      var u;
      try { u = new URL(e.destination.url); } catch (err) { return; }
      if (e.navigationType === "reload" && e.cancelable) {
        e.preventDefault();
        var base = window.__APP_BASENAME__ || "";
        var at = location.pathname.indexOf(base) === 0 ? location.pathname.slice(base.length) : "/";
        port.postMessage({ kind: "restart", path: (at || "/") + location.search + location.hash });
        return;
      }
      if (u.origin !== location.origin || u.pathname.indexOf(runtimeBase + "/") !== 0) return;
      if (!e.cancelable) return;
      e.preventDefault();
      port.postMessage({ kind: "navigate", url: u.pathname.slice(runtimeBase.length) + u.search });
    });
  }
  var page = null;
  function close() { if (page && page.parentNode) page.parentNode.removeChild(page); page = null; }
  function pick(persona) { close(); port.postMessage({ kind: "login-pick", persona: persona }); }
  function el(tag, style, text) {
    var n = document.createElement(tag);
    n.setAttribute("style", style);
    if (text) n.textContent = text;
    return n;
  }
  port.addEventListener("message", function (ev) {
    var r = ev.data;
    if (!r) return;
    if (r.kind !== "login") return;
    close();
    page = el("div", "position:fixed;inset:0;z-index:2147483647;background:#f4f5f7;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;");
    page.setAttribute("data-testid", "loom-idp-login");
    var card = el("div", "background:#fff;border:1px solid #d0d4d9;border-radius:8px;padding:24px;min-width:280px;box-shadow:0 2px 8px rgba(0,0,0,.08);");
    card.appendChild(el("div", "font-size:12px;color:#6b7280;margin-bottom:4px;", "Playground identity provider"));
    card.appendChild(el("h1", "font-size:20px;margin:0 0 4px;", "Sign in"));
    card.appendChild(el("div", "font-size:12px;color:#6b7280;margin-bottom:16px;word-break:break-all;", r.issuer));
    for (var i = 0; i < r.personas.length; i++) {
      (function (name) {
        var b = el("button", "display:block;width:100%;margin:0 0 8px;padding:8px 12px;border:1px solid #2563eb;border-radius:6px;background:#2563eb;color:#fff;font-size:14px;cursor:pointer;text-align:left;", "Continue as " + name);
        b.type = "button";
        b.setAttribute("data-testid", "loom-idp-persona-" + name);
        b.addEventListener("click", function () { pick(name); });
        card.appendChild(b);
      })(r.personas[i]);
    }
    var cancel = el("button", "display:block;width:100%;padding:8px 12px;border:1px solid #d0d4d9;border-radius:6px;background:#fff;font-size:14px;cursor:pointer;", "Cancel");
    cancel.type = "button";
    cancel.setAttribute("data-testid", "loom-idp-cancel");
    cancel.addEventListener("click", function () { pick(null); });
    card.appendChild(cancel);
    page.appendChild(card);
    document.body.appendChild(page);
  });
})();
`.trim();

// Element-select mode (M-T8.20 slice 4) — "click the running app, land on the
// declaration that renders it".
//
// It lives inside the preview document because that is the only place a click
// on the generated app can be observed: the parent cannot see into the iframe
// (and must not, once SANDBOX_ORIGIN is a distinct origin).  The parent turns
// it on and off over the SAME port the runtime forwards ride, so no second
// channel and no `postMessage` to the frame's window are introduced.
//
// Off by default and completely inert until switched on: the listener is
// attached once, in capture phase, and returns immediately unless the mode is
// active.  While active it swallows the click (`preventDefault` +
// `stopPropagation`) — the point is to inspect the element, not to submit the
// form it sits in — and walks up from the target for the nearest
// `data-testid`, which is what the generated pages stamp on every primitive.
const SELECT_CONTROLLER = `
(function () {
  var port = window.__LOOM_PORT__;
  if (!port) return;
  var active = false;
  var HL = "app-select-highlight";
  var style = document.createElement("style");
  style.textContent = "." + HL + "{outline:2px solid #f59e0b !important;outline-offset:-2px;cursor:crosshair !important;}";
  document.head.appendChild(style);
  var hovered = null;
  function clear() {
    if (hovered) { try { hovered.classList.remove(HL); } catch (e) {} }
    hovered = null;
  }
  function nearestTestId(el) {
    while (el && el !== document.documentElement) {
      if (el.getAttribute) {
        var id = el.getAttribute("data-testid");
        if (id) return { id: id, el: el };
      }
      el = el.parentElement;
    }
    return null;
  }
  document.addEventListener("mousemove", function (e) {
    if (!active) return;
    var hit = nearestTestId(e.target);
    if (!hit || hit.el === hovered) return;
    clear();
    hovered = hit.el;
    try { hovered.classList.add(HL); } catch (err) {}
  }, true);
  document.addEventListener("click", function (e) {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    var hit = nearestTestId(e.target);
    clear();
    active = false;
    try {
      port.postMessage({ kind: "selected", testid: hit ? hit.id : null });
    } catch (err) {}
  }, true);
  port.addEventListener("message", function (ev) {
    var r = ev.data;
    if (!r || r.kind !== "select-mode") return;
    active = r.on === true;
    if (!active) clear();
  });
})();
`.trim();

// Content-Security-Policy for the preview document.
//
// This is the egress lock the cross-origin sandbox needs once
// untrusted user expressions run in the preview: it can't phone home.
// It's harmless (pure hardening) while same-origin, so we always emit
// it.  The document loads nothing third-party except the Tailwind
// compiler (shadcn packs only), so the allowlist is small:
//
//   - script-src 'self'        vendor chunks + dynamic-import splits
//                              (served same-origin from deployBase/vendor;
//                              after the origin flip they must be served
//                              from SANDBOX_ORIGIN too, where 'self' still
//                              matches the iframe).
//     'unsafe-inline'          the shim / hostScript / bundle module +
//                              the importmap (all inline).
//     'unsafe-eval'            the Tailwind in-browser JIT (shadcn).
//     cdn.jsdelivr.net         the `@tailwindcss/browser` script (shadcn).
//   - style-src 'self' 'unsafe-inline'   vendor.css link + inline <style>
//                              + Mantine/Tailwind runtime-injected styles.
//   - img-src / font-src       same-origin + data:/blob: (no web fonts
//                              from CDNs in the current packs — if one is
//                              added, widen this).
//   - connect-src 'none'       THE lock.  The app's only network call is
//                              its API, which the fetch shim answers over
//                              the bridge port without touching the
//                              network; any other fetch/XHR/WebSocket is
//                              refused.
//   - base-uri / form-action 'none'   no base-tag hijack, no native form
//                              navigation out of the sandbox.
const PREVIEW_CSP = [
  "default-src 'none'",
  // `blob:` is needed by the in-place reload controller, which mounts
  // each rebuilt bundle as a `<script type="module" src=blob:…>` so
  // the preview refreshes without re-writing the whole document.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net",
  // jsdelivr allowed in style-src so the highlight.js github-dark
  // stylesheet (loaded by the CodeBlock primitive's injected head
  // tags) can apply — script-src already permits the matching
  // highlight.min.js.
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** Whether the bundled CSS is Tailwind 4-authored (shadcn): Tailwind 4
 *  is CSS-first, so globals.css opens with `@import "tailwindcss";` and
 *  carries its config inline via `@theme` / `@custom-variant`.  Such CSS
 *  is compiled in the browser by `@tailwindcss/browser`; anything else
 *  (Mantine's pre-compiled CSS) is a plain stylesheet. */
function isTailwindCss(css?: string): boolean {
  return !!css && /^\s*@import\s+["']tailwindcss["']/m.test(css);
}

function styleTagFor(css?: string): string {
  if (!css) return "";
  // In the playground we have no Tailwind build pipeline
  // (esbuild-wasm's CSS loader is plain text), so Tailwind-authored
  // CSS is routed through an in-browser JIT compiler that processes
  // `<style type="text/tailwindcss">` blocks at load time and
  // watches the DOM for new classes (`@tailwindcss/browser`).
  // Mantine's pre-compiled CSS goes through a plain `<style>` tag — no
  // JIT needed.
  if (isTailwindCss(css)) {
    // `@tailwindcss/browser` resolves `@import "tailwindcss"`
    // itself, but cannot fetch the third-party `@import
    // "tw-animate-css"` (bare specifier, no resolver) — strip it so
    // the compile doesn't error.  Intentional divergence: animation
    // utilities won't run in the preview but render fine in a real
    // `vite build` deploy.
    const compilable = css.replace(/^\s*@import\s+["']tw-animate-css["'];?\s*$/m, "");
    return `<style id="loom-css" type="text/tailwindcss">\n${compilable}\n</style>`;
  }
  return `<style id="loom-css">\n${css}\n</style>`;
}

export function makePreviewHtml(args: MakePreviewArgs): string {
  // A prebuilt-vendor bundle is externalised — every bare import
  // (react, @mantine/core, …) resolves through the prebuilt importmap.
  // A self-contained bundle inlines its deps, so it needs no importmap.
  const map = args.vendorImportmap ?? {};
  const importMapJson = JSON.stringify({ imports: map }, null, 2);
  const vendorCssLink = args.vendorCssUrl
    ? `<link rel="stylesheet" href="${args.vendorCssUrl}">`
    : "";
  // No `<base href>`: relative URLs resolve against the document's
  // own URL (the stub's path on SANDBOX_ORIGIN).  Inject the globals
  // the bundle reads:
  //   - __APP_BASENAME__: feeds <BrowserRouter basename>, so route
  //     resolution survives the iframe being mounted under a deploy
  //     subpath (e.g. `/loc/playground/sandbox`).
  //   - __APP_API_BASE__: absolute path the generator's `config.ts`
  //     uses for `API_BASE_URL`.  Must be absolute (leading `/`) so
  //     fetches don't resolve against the current client-side route;
  //     the inline fetch shim matches this prefix and forwards those
  //     requests over the bridge port (everything else passes through
  //     to the real `fetch`).
  const hostScript =
    args.sandboxBase != null
      ? `<script>` +
        `window.__APP_BASENAME__ = ${JSON.stringify(args.sandboxBase)};` +
        // The shim strips this runtime root; the SPA's API base appends
        // the backend's `/api` mount onto it (so domain fetches forward
        // to the in-worker app as `/api/<route>`, infra stays at root).
        `window.__LOOM_RUNTIME_BASE__ = ${JSON.stringify(args.sandboxBase + "/runtime")};` +
        `window.__APP_API_BASE__ = ${JSON.stringify(args.sandboxBase + "/runtime" + API_BASE_PATH)};` +
        // Put the start route under the basename: the stub's
        // own URL ends in `…/sandbox/index.html`, which BrowserRouter
        // would otherwise fail to match against the user's routes.
        // Same-origin replaceState — never hits the network.
        `try{history.replaceState(null,"",${JSON.stringify(args.sandboxBase + (args.path ?? "/")).replace(/</g, "\\u003c")});}catch(e){}` +
        `</script>`
      : "";
  // In-browser Tailwind compiler — only when the bundle's CSS is
  // Tailwind-authored.  Must run BEFORE the bundle so the DOM
  // observer is registered ahead of first paint.  Tailwind 4 config
  // lives in the CSS (`@theme` / `@custom-variant`), so there is no JS
  // config object to inline.
  const tailwindScripts = isTailwindCss(args.css)
    ? `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Loom Preview</title>
<script>${ESCAPE_END_SCRIPT(RUNTIME_FETCH_SHIM)}</script>
<script>${ESCAPE_END_SCRIPT(CONSOLE_BRIDGE)}</script>
<script type="importmap">
${ESCAPE_END_SCRIPT(importMapJson)}
</script>
${vendorCssLink}
${tailwindScripts}
<!-- highlight.js — for the CodeBlock primitive.  Loaded
     unconditionally so React-rendered <pre><code class="language-…">
     blocks get colourised in the Playground preview.  The
     MutationObserver below re-runs hljs.highlightElement on every
     code block that appears after first paint, since React mounts
     after DOMContentLoaded and hljs.highlightAll() alone would
     miss the entire generated tree. -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/github-dark.min.css">
<script src="https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/highlight.min.js"></script>
<script>
  (function () {
    function apply() {
      if (!window.hljs) return;
      var nodes = document.querySelectorAll("pre code:not([data-hljs])");
      for (var i = 0; i < nodes.length; i++) {
        try { window.hljs.highlightElement(nodes[i]); } catch (e) {}
        nodes[i].setAttribute("data-hljs", "1");
      }
    }
    function arm() {
      apply();
      new MutationObserver(apply).observe(document.body, { childList: true, subtree: true });
    }
    if (document.body) arm();
    else document.addEventListener("DOMContentLoaded", arm);
  })();
</script>
${styleTagFor(args.css)}
<style>
  html, body { margin: 0; padding: 0; height: 100%; }
  body { background: #fff; font-family: system-ui, sans-serif; }
  /* iOS Safari auto-zooms when a focused input has font-size < 16px,
     blowing past the user's pinch-zoom setting and forcing them to
     re-pan after every tap.  Mantine / shadcn primitives ship 14 px
     inputs by default; the @media guard makes sure the override only
     fires on phones where the auto-zoom kicks in, leaving desktop
     typography untouched.  Targets the form-control trio that
     triggers the heuristic; buttons and labels aren't affected. */
  @media (max-width: 768px) {
    input, select, textarea {
      font-size: 16px !important;
    }
  }
</style>
</head>
<body>
<div id="root"></div>
${hostScript}
<script type="module">${ESCAPE_END_SCRIPT(args.js)}</script>
<script>${ESCAPE_END_SCRIPT(RELOAD_CONTROLLER)}</script>
<script>${ESCAPE_END_SCRIPT(SELECT_CONTROLLER)}</script>
<script>${ESCAPE_END_SCRIPT(AUTH_NAVIGATION_CONTROLLER)}</script>
${args.driverUrl ? `<script type="module" src="${args.driverUrl}"></script>` : ""}
</body>
</html>`;
}
