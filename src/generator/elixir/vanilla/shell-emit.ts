// ---------------------------------------------------------------------------
// Shell renderers — plain Phoenix + Ecto skeleton
// (vanilla-foundation-tdd-plan.md): a minimal project that
// `mix compile --warnings-as-errors` accepts.
// The router accepts per-aggregate routes spliced into /api.
// Observability: `renderApplication` / `renderLogFormatter` /
// `renderTelemetry` in `../shell/runtime.ts` + `../telemetry-emit.ts` are
// wired through here so the backend emits the same cross-backend log-event
// catalog (`server_starting` / `_listening` / `_shutdown` / `_drained` +
// `request_start` / `_end`) over the same JSON-per-line envelope as the
// Hono, .NET, Java, and Python backends.
// ---------------------------------------------------------------------------

import { FROZEN_SYSTEM_TABLES } from "../../../ir/plan/system-tables.js";
import {
  type BoundedContextIR,
  DEFAULT_SOURCE_LOCALE,
  type UiIR,
} from "../../../ir/types/loom-ir.js";
import { AUTH_BASE_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { DEV_AUTH_DISABLED_LOG, DEV_AUTH_ENV } from "../../../util/dev-claims.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { RUNTIME_ENV, RUNTIME_HEADERS } from "../../../util/runtime-wire-names.js";
import {
  resetTableDiscoverySql,
  TEST_RESET_ENV,
  TEST_RESET_HEADER,
  TEST_RESET_PATH,
  TEST_RESET_TOKEN_ENV,
} from "../../../util/test-reset.js";
import type { BootRequiredSetting } from "../../_auth/boot-required.js";
import { NPM_FETCH_RETRY_FLAGS } from "../../_docker/node-stage.js";
import { uiUsesLocaleSwitcher } from "../../_frontend/locale-switcher-use.js";
import { renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import type { LoadedPack } from "../../_packs/loader.js";
import { packChromeCatalog } from "../../_packs/pack-chrome.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import type { ApiRoute } from "../api-emit.js";
import {
  GETTEXT_DEP,
  GETTEXT_DOMAIN,
  heexCldrEnabled,
  ICU_DEPS,
  renderCldrBackend,
  renderGettextBackend,
  renderGettextCatalog,
  renderIcuRuntime,
  shellChromeAria,
  shellChromeText,
} from "../i18n.js";
import {
  apiNamespace,
  hostFile,
  IMPLICIT_API,
  kernelColumnTypeFile,
  kernelFile,
  kernelModule,
  platformFile,
  platformModule,
  WEB_SCHEMAS_PATH_PATTERN,
  webControllerFile,
  webEntryFile,
  webFile,
  webPlatformFile,
  webPlatformModule,
} from "../layout.js";
import type { LiveRoute } from "../liveview-emit.js";
import {
  gettextLocale,
  phoenixLocaleModel,
  renderLocaleHook,
  renderLocaleModule,
  renderLocalePlug,
  renderLocaleSelect,
  renderLocaleTest,
} from "../locale.js";
import {
  renderApplication,
  renderLiveNav,
  renderLogFormatter,
  renderPostCommit,
  renderRequestContext,
} from "../shell/runtime.js";
import { renderLayouts } from "../shell/web.js";
import { renderTelemetry } from "../telemetry-emit.js";
import {
  exCode,
  exFixedDetail,
  exInternalFallback,
  exSentence,
  exStatus,
  exTitle,
} from "../wire-policy-ex.js";
import { exFrameworkTimestampType } from "./codec-spelling-ex.js";
import { renderLoomDatetimeModule } from "./datetime-type-emit.js";
import {
  renderGuardErrorModule,
  renderMalformedIfMatchErrorModule,
  renderNotImplementedErrorModule,
} from "./denial.js";
import { renderRepoReadScope } from "./read-scope-emit.js";
import { renderRecordsModule } from "./records-emit.js";
import {
  renderSavePreconditionErrorModule,
  savePreconditionProblemsOf,
} from "./save-precondition-ex.js";
import { renderObanConfig } from "./scheduler-emit.js";
import { renderVanillaSecurityHeaders } from "./security-headers-emit.js";
import { renderLoomValueObjectModule } from "./value-object-type-emit.js";

export function emitVanillaShellFiles(
  appName: string,
  appModule: string,
  // The deployable's loaded HEEx design pack — owns the design-vocabulary
  // shell surface (core_components.ex, root/app layouts).  The emitter
  // prepares the VMs; the pack's templates own the markup, so
  // `design: coreComponents` vs `design: daisyui` genuinely diverge.
  pack: LoadedPack,
  out: Map<string, string>,
  apiRoutes: ApiRoute[] = [],
  extraHexDeps: Record<string, string> = {},
  authEnabled = false,
  oidc = false,
  // LiveView spine — when the deployable mounts a HEEx `ui:`, these are the
  // `live "<route>", <Module>` entries spliced into a `live_session` and the
  // flag that turns on the live socket + browser pipeline + LiveView deps.
  // Empty / false ⇒ the byte-identical JSON-API-only shell (no live_view dep,
  // no browser pipeline, no layouts/CoreComponents/Nav).
  liveRoutes: LiveRoute[] = [],
  hasSidebar = false,
  // Embedded-SPA host (`hosts:` a React/Vue/Svelte ui): the endpoint serves the
  // built bundle from `priv/static/app` at `/app` via Plug.Static and the
  // router adds the `/app/*` client-side deep-link fallback (→ index.html) plus
  // a `/` → `/app` redirect, both through a minimal `SpaController`.  False ⇒
  // the byte-identical shell (no SPA static plug, no fallback).  Mutually
  // exclusive with LiveView (an embedded-SPA deployable emits no HEEx pages).
  hasEmbeddedSpa = false,
  // timerSource scheduling (scheduling.md): the owned-timer supervision
  // children (Oban first when present, then the timer GenServer module names),
  // appended to the supervision tree in `renderApplication`.  Empty ⇒ no
  // timer children.
  schedulerChildren: string[] = [],
  // Durable-timer (cron:) support: adds the Oban config block to config.exs.
  usesOban = false,
  // OIDC JWKS strategy child(ren) — started BEFORE the Endpoint so a
  // `first_fetch_sync` fetch warms the signer cache before `/health` serves.
  preEndpointChildren: string[] = [],
  /** The mounted ui — present only when it has extractable
   *  user-visible strings, in which case the Gettext backend + `priv/gettext`
   *  catalog are emitted and the `gettext` dep + `html_helpers` import ride
   *  along.  Undefined ⇒ no i18n output at all. */
  i18nUi: UiIR | undefined = undefined,
  /** This deployable's authored backend validation messages — the
   *  SECOND source of catalog entries beside the ui.  Non-empty turns the
   *  Gettext backend + `priv/gettext` tree + hex dep on even for a
   *  JSON-API-only deployable, whose 422 handler resolves through them. */
  validationMessages: readonly { code: string; text: string }[] = [],
  /** First-boot seed modules (`<App>.<Ctx>.Seeds`) — appended to
   *  `Application.start/2` after the supervision tree is up.  Empty ⇒ no
   *  seeding calls. */
  seedModules: readonly string[] = [],
  /** The port `mix phx.server` listens on in dev when PORT is unset — the
   *  deployable's declared port. */
  devPort = 4000,
  /** The system's source language: the `.po` tree's locale, gettext's default
   *  locale, the CLDR backend's locale and the layouts' `<html lang>`. */
  sourceLocale: string = DEFAULT_SOURCE_LOCALE,
  /** Every context of the system — keys the identity-keyed model text in the
   *  `.po` catalog. */
  modelTextContexts: readonly BoundedContextIR[] = [],
  /** Translated catalogs from the translator tree (`ddd i18n`), keyed by locale
   *  tag.  Each becomes a `priv/gettext/<locale>/LC_MESSAGES/default.po`, and
   *  its tag joins the negotiation's known-locale table. */
  translations: ReadonlyMap<string, Record<string, string>> = new Map(),
  /** The env(…)-bound auth settings the release refuses to boot without. */
  bootRequired: readonly BootRequiredSetting[] = [],
  /** The system's namespace — names the locale cookie. */
  namespace = "app",
): void {
  const hasLiveView = liveRoutes.length > 0 || hasSidebar;
  // Either source of translatable strings turns the runtime on.
  const i18nEnabled = i18nUi !== undefined;
  // The SECOND-tier i18n gate (D-I18N-HEEX-ICU, D-HEEX-I18N-FORMAT): the CLDR
  // runtime ships only for a ui that INTERPOLATES or renders a locale-formatted
  // date or amount, so a translatable-but-literal-only app pays for no CLDR dep.
  const icuEnabled = i18nUi !== undefined && heexCldrEnabled(i18nUi);
  // The locale model: the source plus every translated catalog.  The
  // negotiation wiring (plug, `on_mount`, `<html lang dir>`, the shell
  // switcher) ships when there is a second locale to negotiate to, or when a
  // page places a `LocaleSwitcher` itself; the matcher module itself rides
  // with the gettext runtime because the 422 renderer resolves through it.
  const localeModel = phoenixLocaleModel(sourceLocale, [...translations.keys()], namespace);
  const localeNegotiation =
    i18nEnabled &&
    hasLiveView &&
    (localeModel.entries.length >= 2 || (i18nUi !== undefined && uiUsesLocaleSwitcher(i18nUi)));
  // Swoosh boots its default API client (Hackney) when the `:swoosh`
  // application starts — even for the SMTP adapter, which sends through
  // gen_smtp and needs no HTTP client.  The smtp mailer pulls `swoosh` +
  // `gen_smtp` but NOT `hackney`, so left alone the app crashes at boot with
  // "missing hackney dependency".  When Swoosh is present with no HTTP adapter
  // (ses/sendgrid pull `hackney`), disable the api_client so `:swoosh` starts.
  const swooshSmtpOnly = "swoosh" in extraHexDeps && !("hackney" in extraHexDeps);
  out.set(
    "mix.exs",
    renderVanillaMixExs(
      appName,
      appModule,
      extraHexDeps,
      authEnabled && oidc,
      hasLiveView,
      i18nEnabled,
      icuEnabled,
    ),
  );
  out.set(".formatter.exs", renderVanillaFormatterExs());
  // Application boot — shared renderer emits the catalog
  // `server_starting` / `server_listening` / `server_shutdown` /
  // `server_drained` events at the supervisor boundary.  Its children
  // list references `${appModule}.Repo`, `Phoenix.PubSub`,
  // `${platformModule(appModule, "Telemetry")}`, `${appModule}Web.Endpoint` — vanilla
  // emits each of those (Telemetry is at lib/<app>/platform/telemetry.ex,
  // not lib/<app>_web/telemetry.ex).
  out.set(
    hostFile(appName, "application.ex"),
    renderApplication(
      appName,
      appModule,
      schedulerChildren,
      preEndpointChildren,
      seedModules,
      authEnabled && !oidc ? devAuthBootLog() : elixirBootRequiredAuth(appName, bootRequired),
    ),
  );
  // `mix run priv/repo/seeds.exs` — the canonical Phoenix manual entry, over
  // the SAME modules the boot path calls (so a hand-run and a boot can't
  // disagree).  Emitted only when something actually seeds; the boot path is
  // what the runtime relies on.
  if (seedModules.length > 0) {
    out.set(
      "priv/repo/seeds.exs",
      lines(
        `# Auto-generated.  Do not edit by hand.`,
        `#`,
        `# Manual seeding entry: \`mix run priv/repo/seeds.exs\`.  The SERVER seeds`,
        `# itself at boot (\`<App>.Application.start/2\` calls the same modules once`,
        `# the Repo is supervised), so this script exists for the out-of-band case`,
        `# — e.g. applying an opt-in dataset to an already-migrated database:`,
        `#`,
        `#     ${RUNTIME_ENV.seed}=demo mix run priv/repo/seeds.exs`,
        `#`,
        `# Ship-once per dataset via the \`${RUNTIME_TABLES.seed}\` marker, so re-running is a`,
        `# no-op for datasets already applied.`,
        ...seedModules.map((m) => `${m}.run()`),
        ``,
      ),
    );
  }
  out.set(hostFile(appName, "repo.ex"), renderVanillaRepo(appName, appModule));
  // Cross-backend log envelope — `<App>.Platform.LogFormatter` renders one JSON
  // line per Logger event preserving the catalog metadata (event,
  // request_id, method, path, status, duration_ms, …).  Wired into
  // `:logger`'s default formatter via config/config.exs.
  out.set(platformFile(appName, "LogFormatter"), renderLogFormatter(appModule));
  // Catalog `:telemetry` translator — attaches to Phoenix endpoint
  // events and emits `request_start` / `request_end` over the JSON
  // envelope.  `emitTrace: false` omits domain-trace handlers that would
  // reference `[:ash, …]` telemetry events the plain backend never raises.
  out.set(platformFile(appName, "Telemetry"), renderTelemetry({ appName, appModule }));
  // Ambient execution-context carrier (Logger.metadata) — the Plug is mounted
  // in the endpoint after Plug.RequestId.
  out.set(
    platformFile(appName, "RequestContext"),
    renderRequestContext(appModule, { source: sourceLocale, negotiated: i18nEnabled }),
  );
  // Post-commit effect buffer a transactional workflow opens (M-T4.3 item 6).
  out.set(platformFile(appName, "PostCommit"), renderPostCommit(appModule));
  // The typed guard denial a pure body (`function` / `domainService` /
  // pure-core op) raises — `<App>.Kernel.GuardError`, with the rung in its `:kind`
  // field so the controller rescue routes on a FIELD rather than on the
  // message prefix.  Domain layer, not `<App>Web.*`: `function-emit` /
  out.set(kernelFile(appName, "GuardError"), renderGuardErrorModule(appModule));
  // A guarded write that finds its stored row no longer satisfying a save-time
  // precondition raises this; the fault handler answers it.
  const savePreconditionDocs = savePreconditionProblemsOf(modelTextContexts);
  if (savePreconditionDocs.length > 0) {
    out.set(
      kernelFile(appName, "SavePreconditionError"),
      renderSavePreconditionErrorModule(appModule, savePreconditionDocs),
    );
  }
  out.set(kernelFile(appName, "NotImplementedError"), renderNotImplementedErrorModule(appModule));
  out.set(
    kernelFile(appName, "MalformedIfMatchError"),
    renderMalformedIfMatchErrorModule(appModule),
  );
  out.set(kernelFile(appName, "GuardError"), renderGuardErrorModule(appModule));
  // The declared-`datetime` column type — a UTC instant at MILLISECOND
  // precision (RS-38).  Every datetime field of every schema is typed as it.
  out.set(kernelColumnTypeFile(appName, "loom_datetime"), renderLoomDatetimeModule());
  // The single value-object column type + value-object equality — every VO
  // column is typed as it and every VO `==` calls it.
  out.set(kernelColumnTypeFile(appName, "loom_value_object"), renderLoomValueObjectModule());
  // The read/write seam: every emitted read composes a stored value object
  // from its leaf columns here, every write decomposes it (records-emit.ts).
  out.set(platformFile(appName, "RepoRecords"), renderRecordsModule(appModule));
  out.set(
    webEntryFile(appName),
    // The TEMPLATE-side gate is the ui, not the merged catalog: `pgettext/2` in
    // `html_helpers` exists for `~H` templates, and a JSON-API-only deployable
    // has none (its 422 handler calls the gettext runtime fully-qualified).
    renderVanillaWebModule(appName, appModule, hasLiveView, i18nUi !== undefined, icuEnabled),
  );
  out.set(
    webFile(appName, "endpoint.ex"),
    renderVanillaEndpoint(appName, appModule, hasLiveView, hasEmbeddedSpa),
  );
  out.set(
    webFile(appName, "router.ex"),
    renderVanillaRouter(
      appModule,
      apiRoutes,
      authEnabled,
      oidc,
      liveRoutes,
      hasEmbeddedSpa,
      localeNegotiation,
    ),
  );
  // Embedded-SPA fallback controller — serves the built `priv/static/app/
  // index.html` for `/app` deep-links (Plug.Static handles real asset files
  // first) and redirects `/` → `/app`.  Emitted only for a `hosts:` deployable.
  if (hasEmbeddedSpa) {
    out.set(
      webControllerFile(appName, "spa_controller.ex"),
      renderVanillaSpaController(appName, appModule),
    );
  }
  // LiveView spine files — only when a HEEx `ui:` is mounted.  The
  // CoreComponents library + layouts (module + root/app HEEx) + the Nav
  // on_mount hook reuse the shared shell renderers.  Omitted on a
  // JSON-API-only deployable (no LiveView dep to support them).
  if (hasLiveView) {
    out.set(
      webFile(appName, "components/core_components.ex"),
      pack.render("core-components", {
        webModule: `${appModule}Web`,
        sortEvent: RT.sortEvent,
        pageEvent: RT.pageEvent,
      }),
    );
    out.set(webFile(appName, "components/layouts.ex"), renderLayouts(appName, appModule));
    out.set(
      webFile(appName, "components/layouts/root.html.heex"),
      pack.render("main", {
        appName,
        lang: sourceLocale,
        dir: localeModel.entries[0]?.dir ?? "ltr",
        localeNegotiation,
        localeAssign: RT.locale,
        dirAssign: RT.htmlDir,
      }),
    );
    // The app layout's chrome strings arrive pre-rendered (raw English, or
    // the pgettext call under i18n) so the pack template only places them.
    out.set(
      webFile(appName, "components/layouts/app.html.heex"),
      pack.render("app-shell", {
        hasSidebar,
        webModule: `${appModule}Web`,
        currentUser: authEnabled,
        skipToContent: shellChromeText("skipToContent", i18nEnabled),
        primaryNavAria: shellChromeAria("primaryNav", i18nEnabled),
        // The switcher joins the header at two or more locales, like the React
        // shell; its option labels are generate-time endonyms.
        localeSwitcher:
          localeNegotiation && localeModel.entries.length >= 2
            ? renderLocaleSelect(appModule, localeModel.entries)
            : "",
      }),
    );
    out.set(webFile(appName, "nav.ex"), renderLiveNav(appModule));
  }
  // Translation runtime — the Gettext backend, plus the source-language
  // catalog built from the SAME `buildUiCatalog` the other five frontends'
  // runtimes read, MERGED with this deployable's backend validation messages.
  // Two halves, one `.po` tree: a Loom key is globally unique and is always the
  // `msgctxt`, so `mix gettext.merge` and every `.po` importer see one catalog.
  //
  // NOT LiveView-gated: a JSON-API-only deployable with a named rule needs the
  // backend + catalog too.  Neither half ⇒ no module, no `priv/gettext`, no
  // dep.
  if (i18nEnabled) {
    out.set(webFile(appName, "gettext.ex"), renderGettextBackend(appName, appModule));
    out.set(webFile(appName, "locale.ex"), renderLocaleModule(appModule, localeModel, icuEnabled));
    if (localeNegotiation) {
      // The negotiation fallbacks are only worth a generated test where there
      // is something to negotiate.  `mix test` needs the helper whether or not
      // the model also declares `test` blocks (the domain-test emitter writes
      // the identical file).
      out.set("test/test_helper.exs", "ExUnit.start()\n");
      out.set("test/locale_test.exs", renderLocaleTest(appModule, localeModel, hasLiveView));
      out.set(webFile(appName, "locale_plug.ex"), renderLocalePlug(appModule));
      out.set(webFile(appName, "locale_hook.ex"), renderLocaleHook(appModule));
    }
    // The active HEEx pack's DECLARED chrome (D-PACK-CHROME) — English baked
    // into the pack's own `.hbs`, which no IR walk sees.  `pack ?` because a
    // JSON-API-only deployable reaches this with no pack at all, and that
    // deployable can still have a catalog (authored rule messages).
    const packChrome = pack ? packChromeCatalog(pack.manifest) : {};
    out.set(
      `priv/gettext/${GETTEXT_DOMAIN}.pot`,
      renderGettextCatalog(
        i18nUi,
        "pot",
        validationMessages,
        packChrome,
        sourceLocale,
        modelTextContexts,
      ),
    );
    out.set(
      `priv/gettext/${sourceLocale}/LC_MESSAGES/${GETTEXT_DOMAIN}.po`,
      renderGettextCatalog(
        i18nUi,
        "po",
        validationMessages,
        packChrome,
        sourceLocale,
        modelTextContexts,
      ),
    );
    // One `.po` per translated locale, scoped to this deployable's keys.
    for (const locale of [...translations.keys()].sort()) {
      if (locale === sourceLocale) continue;
      out.set(
        `priv/gettext/${gettextLocale(locale)}/LC_MESSAGES/${GETTEXT_DOMAIN}.po`,
        renderGettextCatalog(
          i18nUi,
          "po",
          validationMessages,
          packChrome,
          locale,
          modelTextContexts,
          translations.get(locale) ?? {},
        ),
      );
    }
    // ICU formatting runs OVER gettext's result, so it ships only alongside
    // it — and only for a ui with an interpolated message.
    if (icuEnabled) {
      out.set(
        hostFile(appName, "cldr.ex"),
        renderCldrBackend(
          appModule,
          sourceLocale,
          localeModel.entries.map((e) => e.tag),
        ),
      );
      out.set(webFile(appName, "i18n.ex"), renderIcuRuntime(appModule));
    }
  }
  out.set(webPlatformFile(appName, "ErrorJSON"), renderVanillaErrorJson(appModule));
  // Global error boundary + failure sink, the HEEx arm.  Only when
  // this deployable mounts LiveView: with `json` alone in `render_errors`'
  // `formats:` list (below), an HTML-accepting request that errors
  // BELOW the router (a bad path, a plug crash before `mount/3`, the initial
  // disconnected/"dead" render) would fall through to Phoenix's own bare
  // built-in fallback instead of anything this app styles — the dead-render half of
  // what a JSX frontend's top-level `ErrorBoundary` covers. A LiveView crash
  // AFTER the socket connects is a different failure and needs no code here:
  // `phoenix_live_view.js` already shows its own reconnect/error overlay and
  // the crashed process's exit is logged through the SAME `:logger` pipeline
  // (`log_formatter.ex`) every other backend's failure sink writes through —
  // OTP supervision gives LiveView the render-time boundary + failure sink
  // for free once the socket is live; only the DEAD path needs one added.
  if (hasLiveView) {
    out.set(
      webPlatformFile(appName, "ErrorHTML"),
      renderVanillaErrorHtml(appModule, {
        source: sourceLocale,
        dir: localeModel.entries[0]?.dir ?? "ltr",
        negotiated: i18nEnabled,
      }),
    );
  }
  out.set(webPlatformFile(appName, "SecurityHeaders"), renderVanillaSecurityHeaders(appModule));
  out.set(
    webFile(appName, "body_parser.ex"),
    renderVanillaBodyParser(
      appModule,
      apiRoutes.filter((r) => r.bodyless && !r.path.startsWith("!root:")),
    ),
  );
  out.set(
    webFile(appName, "fault_handler.ex"),
    renderVanillaFaultHandler(appModule, savePreconditionDocs.length > 0),
  );
  out.set(
    webPlatformFile(appName, "NotFoundController"),
    renderVanillaNotFoundController(appModule),
  );
  out.set(webPlatformFile(appName, "HealthController"), renderVanillaHealthController(appModule));
  out.set(webPlatformFile(appName, "MetricsController"), renderVanillaMetricsController(appModule));
  out.set(
    webPlatformFile(appName, "TestResetController"),
    renderVanillaTestResetController(appModule, seedModules),
  );
  out.set(
    "config/config.exs",
    renderVanillaConfig(
      appName,
      appModule,
      swooshSmtpOnly,
      usesOban,
      authEnabled && oidc,
      hasLiveView,
      i18nEnabled ? sourceLocale : DEFAULT_SOURCE_LOCALE,
    ),
  );
  out.set("config/dev.exs", renderVanillaDev(appName, appModule, devPort));
  out.set("config/prod.exs", renderVanillaProd(appName, appModule));
  out.set("config/runtime.exs", renderVanillaRuntime(appName, appModule));
  out.set("config/test.exs", renderVanillaTest(appName, appModule, authEnabled && oidc));
}

function renderVanillaMixExs(
  appName: string,
  appModule: string,
  extraHexDeps: Record<string, string>,
  oidc: boolean,
  hasLiveView: boolean,
  /** True when the mounted ui has extractable user-visible strings —
   *  adds the `gettext` dep the generated backend + `priv/gettext/**` need.
   *  False ⇒ no `gettext` dep. */
  i18nEnabled = false,
  /** True when that ui INTERPOLATES or renders a locale-formatted date or amount
   *  (D-I18N-HEEX-ICU, D-HEEX-I18N-FORMAT) — adds the CLDR packages the
   *  generated `icu/2` and `format_date/1` format through.
   *  Strictly narrower than `i18nEnabled`: a literal-only app never pays the
   *  CLDR compile. */
  icuEnabled = false,
): string {
  // LiveView dep — only when the deployable mounts a HEEx `ui:`.
  // `phoenix_html` is already in the base set; LiveView adds
  // `phoenix_live_view` (the `~H`/`live` runtime).  Pinned to `~> 1.0`.
  const liveViewDep = hasLiveView ? `,\n      {:phoenix_live_view, "1.2.13"}` : "";
  // Dev convenience for the pack-emitted assets pipeline: `mix assets.build`
  // compiles assets/ (tailwind + esbuild via npm) into priv/static/assets —
  // the same step the Dockerfile's assets-build stage runs for the image.
  // Only LiveView deployables ship assets/, so only they get the alias.
  const assetsAlias = hasLiveView
    ? `,\n      "assets.build": [\n        "cmd --cd assets npm install --no-audit --no-fund ${NPM_FETCH_RETRY_FLAGS}",\n        "cmd --cd assets npm run build"\n      ]`
    : "";
  // Translation runtime — only when the ui has strings to translate.
  const gettextDep = i18nEnabled ? `,\n      ${GETTEXT_DEP}` : "";
  // The ICU engine (D-I18N-HEEX-ICU) — second-tier, so a translatable app with
  // no interpolation keeps the pre-slice dep list byte-for-byte.
  const icuDeps = icuEnabled ? ICU_DEPS.map((d) => `,\n      ${d}`).join("") : "";
  // Resource-adapter hex deps (s3 → ex_aws_s3, rabbitmq → amqp, restApi →
  // req) ride alongside the core Phoenix/Ecto set.  Sorted for stable output.
  // Values already include the surrounding `"…"`.
  const extraBlock = Object.keys(extraHexDeps)
    .sort()
    .map((k) => `,\n      {:${k}, ${extraHexDeps[k]}}`)
    .join("");
  // The generated Auth plug verifies the Bearer JWT with the idiomatic `joken`
  // + `joken_jwks` libraries (the Elixir analogue of jose createRemoteJWKSet /
  // Nimbus / PyJWKClient / ConfigurationManager): joken_jwks owns the cached,
  // periodically-refreshed JWKS keyed by `kid`.  The OIDC discovery + token
  // exchange (the authorization-code handshake) still ride the built-in
  // `:httpc` (`:inets`/`:ssl`).  Added only when an `auth { oidc }` block is
  // present.
  const oidcDep = oidc ? `,\n      {:joken, "2.7.0"},\n      {:joken_jwks, "1.7.0"}` : "";
  const oidcApps = oidc ? ", :inets, :ssl" : "";
  return `# Auto-generated.
defmodule ${appModule}.MixProject do
  use Mix.Project

  def project do
    [
      app: :${appName},
      version: "0.1.0",
      elixir: "~> 1.16",
      elixirc_paths: elixirc_paths(Mix.env()),
      start_permanent: Mix.env() == :prod,
      aliases: aliases(),
      deps: deps()
    ]
  end

  def application do
    [
      mod: {${appModule}.Application, []},
      extra_applications: [:logger, :runtime_tools${oidcApps}]
    ]
  end

  defp elixirc_paths(:test), do: ["lib", "test/support"]
  defp elixirc_paths(_), do: ["lib"]

  defp deps do
    [
      {:phoenix, "1.8.16"},
      {:phoenix_ecto, "4.7.0"},
      {:ecto_sql, "3.14.0"},
      {:postgrex, "0.22.4"},
      {:phoenix_html, "4.3.0"},
      {:jason, "1.4.5"},
      {:uuidv7, "1.0.0"},
      # Bandit, not Plug.Cowboy.  Phoenix 1.8's own default adapter, and the
      # reason it is spelled out here: the cowboy chain (plug_cowboy ->
      # cowboy -> cowlib) ends at cowlib, whose latest release IS the one
      # carrying CVE-2026-43966 (HTTP response splitting) and CVE-2026-43969
      # (cookie header injection).  There is nothing to bump to, so every
      # generated Elixir project shipped a flagged transitive dependency it
      # never actually needed.  Bandit is pure Elixir and pulls none of it.
      {:bandit, "1.13.1"},
      {:open_api_spex, "3.22.4"},
      {:telemetry_metrics, "1.2.0"},
      {:telemetry_metrics_prometheus_core, "1.2.1"},
      # OpenTelemetry tracing: the RequestContext plug opens a SERVER
      # span per request; exported via OTLP/HTTP only when a collector endpoint
      # is set (config/runtime.exs).
      {:opentelemetry_api, "1.5.0"},
      {:opentelemetry, "1.7.0"},
      {:opentelemetry_exporter, "1.11.0"}${liveViewDep}${gettextDep}${icuDeps}${extraBlock}${oidcDep}
    ]
  end

  defp aliases do
    [
      setup: ["deps.get", "ecto.setup"],
      "ecto.setup": ["ecto.create", "ecto.migrate"],
      # One run per migration chain, each against its own schema_migrations
      # (${hostFile(appName, "release.ex")}) — Ecto's own task runs one folder.
      "ecto.migrate": ["run --no-start -e ${appModule}.Release.migrate()"],
      "ecto.reset": ["ecto.drop", "ecto.setup"]${assetsAlias}
    ]
  end
end
`;
}

function renderVanillaFormatterExs(): string {
  // The generated OpenApiSpex schema modules (every unit's `schemas/` folder
  // under `lib/<app>_web/`) are machine-emitted nested-struct literals that
  // `mix format` reflows by width; they are never hand-edited, so they are
  // excluded from the format gate.  Every hand-extendable file (domain,
  // controllers, workflows) IS formatted.  `.formatter.exs` is evaluated, so
  // `inputs` is computed and the schema subtrees rejected.
  return `[
  import_deps: [:ecto, :ecto_sql, :phoenix],
  inputs:
    (["mix.exs", ".formatter.exs"] ++ Path.wildcard("{config,lib,test}/**/*.{ex,exs}"))
    |> Enum.reject(&Regex.match?(~r{${WEB_SCHEMAS_PATH_PATTERN}}, &1))
]
`;
}

function renderVanillaRepo(appName: string, appModule: string): string {
  return `# Auto-generated.
defmodule ${appModule}.Repo do
  use Ecto.Repo,
    otp_app: :${appName},
    adapter: Ecto.Adapters.Postgres
${renderRepoReadScope()}end
`;
}

function renderVanillaWebModule(
  _appName: string,
  appModule: string,
  hasLiveView: boolean,
  /** True when the ui translates — `import <App>Web.Gettext` joins
   *  `html_helpers` so `pgettext/2` resolves unqualified inside every `~H`
   *  template.  False ⇒ no import. */
  i18nEnabled = false,
  /** True when the ui needs the CLDR runtime — `import`s the generated helper so
   *  `icu/2` and `format_date/1` resolve inside every `~H`
   *  template (D-I18N-HEEX-ICU, D-HEEX-I18N-FORMAT). */
  icuEnabled = false,
): string {
  const webModule = `${appModule}Web`;
  // LiveView spine: a HEEx `ui:` needs the `:live_view` / `:html` /
  // `:component` quotes (each pulls in the `~H` sigil + CoreComponents +
  // verified routes), and the router quote must import
  // `Phoenix.LiveView.Router` so the `live` macro is in scope.  A JSON-API
  // -only deployable emits the minimal byte-identical web module instead.
  if (!hasLiveView) {
    return `# Auto-generated.
defmodule ${webModule} do
  @moduledoc """
  The entrypoint for defining the web interface.  Use the helpers to
  build controllers, routers, etc:

      use ${webModule}, :controller
  """

  def controller do
    quote do
      use Phoenix.Controller, formats: [:json]
      import Plug.Conn
    end
  end

  def router do
    quote do
      use Phoenix.Router
      import Plug.Conn
      import Phoenix.Controller
    end
  end

  defmacro __using__(which) when is_atom(which) do
    apply(__MODULE__, which, [])
  end
end
`;
  }
  return `# Auto-generated.
defmodule ${webModule} do
  @moduledoc """
  The entrypoint for defining the web interface, such as controllers,
  components, and so on.  This can be used in your application as:

      use ${webModule}, :live_view

  """

  def live_view do
    quote do
      use Phoenix.LiveView, layout: {${webModule}.Layouts, :app}
      unquote(html_helpers())
    end
  end

  def live_component do
    quote do
      use Phoenix.LiveComponent
      unquote(html_helpers())
    end
  end

  def controller do
    quote do
      use Phoenix.Controller, formats: [:json]
      import Plug.Conn
    end
  end

  def router do
    quote do
      use Phoenix.Router
      import Plug.Conn
      import Phoenix.Controller
      import Phoenix.LiveView.Router
    end
  end

  def verified_routes do
    quote do
      use Phoenix.VerifiedRoutes,
        endpoint: ${webModule}.Endpoint,
        router: ${webModule}.Router,
        statics: ~w(assets fonts images favicon.ico robots.txt)
    end
  end

  def component do
    quote do
      use Phoenix.Component
      unquote(html_helpers())
    end
  end

  def html do
    quote do
      use Phoenix.Component
      import Phoenix.Controller,
        only: [get_csrf_token: 0, view_module: 1, view_template: 1]
      unquote(html_helpers())
    end
  end

  defp html_helpers do
    quote do
      import Phoenix.HTML
      import ${webModule}.CoreComponents${
        // Gettext >= 0.26 SPLIT the backend from the macros: `use Gettext.Backend`
        // defines the backend module, and a consumer gets `pgettext/2` from
        // `use Gettext, backend: …` — an `import` of the backend brings in
        // nothing, which the real compiler reports as `undefined function
        // pgettext/2` at every call site.
        i18nEnabled ? `\n      use Gettext, backend: ${webModule}.Gettext` : ""
      }${
        // The ICU formatting step that runs over gettext's result.  Named
        // `icu/2` rather than `format/2` precisely because this import
        // lands in every template, where a generic name would collide.
        icuEnabled ? `\n      import ${webModule}.I18n` : ""
      }
      alias Phoenix.LiveView.JS
      unquote(verified_routes())
    end
  end

  defmacro __using__(which) when is_atom(which) do
    apply(__MODULE__, which, [])
  end
end
`;
}

function renderVanillaEndpoint(
  appName: string,
  appModule: string,
  hasLiveView: boolean,
  hasEmbeddedSpa: boolean,
): string {
  // LiveView spine: the live socket carries the WebSocket connection
  // (session forwarded so a future auth slice can read it), and
  // `Plug.Static` serves `priv/static` so the root layout's
  // `~p"/assets/app.css"` / `app.js` references resolve.  A JSON-API-only
  // deployable serves no static assets and mounts no live socket.
  const liveSocket = hasLiveView
    ? `  socket "/live", Phoenix.LiveView.Socket, websocket: [connect_info: [session: @session_options]]

`
    : "";
  const liveViewPlugs = hasLiveView
    ? `  plug Plug.Static,
    at: "/",
    from: :${appName},
    gzip: false,
    only: ~w(assets fonts images favicon.ico robots.txt)

`
    : "";
  // Embedded-SPA host: serve the built Vite bundle from `priv/static/app`
  // (dropped there by the Dockerfile's `spa-build` stage) at `/app`.  The
  // SPA's `index.html` references `/app/assets/…` (vite `base: "/app/"`), so
  // real asset requests resolve here before the router's `/app/*` fallback
  // fires for client-side routes.  `only:` is omitted so every hashed Vite
  // asset filename is served (the dir holds only the SPA bundle).
  const spaStaticPlug = hasEmbeddedSpa
    ? `  plug Plug.Static,
    at: "/app",
    from: {:${appName}, "priv/static/app"},
    gzip: false

`
    : "";
  return `# Auto-generated.
defmodule ${appModule}Web.Endpoint do
  use Phoenix.Endpoint, otp_app: :${appName}

  @session_options [
    store: :cookie,
    key: "_${appName}_key",
    signing_salt: "${appName}_dev",
    same_site: "Lax"
  ]

${liveSocket}  # First, so every response the endpoint sends — static assets included —
  # carries the baseline security headers.
  plug ${webPlatformModule(`${appModule}Web`, "SecurityHeaders")}

${liveViewPlugs}${spaStaticPlug}  plug Plug.RequestId
  plug ${platformModule(appModule, "RequestContext")}
  plug Plug.Telemetry, event_prefix: [:phoenix, :endpoint]

  plug ${appModule}Web.BodyParser,
    parsers: [:urlencoded, :multipart, :json],
    pass: ["*/*"],
    json_decoder: Phoenix.json_library()

  plug Plug.MethodOverride
  plug Plug.Head
  plug Plug.Session, @session_options
  # The router is mounted THROUGH the app-global fault floor, not
  # directly: every fault raised at or below the router — a controller raise, a
  # plug in a pipeline, an \`Ecto\` timeout — is answered by us in RFC 7807
  # instead of by \`Phoenix.Endpoint.RenderErrors\` in whatever shape and content
  # type the framework picks.  See ${appModule}Web.FaultHandler.
  plug ${appModule}Web.FaultHandler
end
`;
}

/** A router line: either a real route, or the F8 static-sub-path method guard
 *  synthesised after it. */
type RouterLine = ApiRoute & { guard?: true };

/**
 * The static-sub-path 405 guard on Phoenix.
 *
 * A phoenix router keys on (method, path) IN DECLARATION ORDER, so
 * `DELETE /api/articles/by_owner` falls through `get "/articles/by_owner"`
 * (wrong verb) into `delete "/articles/:id"` and binds `id = "by_owner"` — the
 * request never reaches `NotFoundController` (the only 405+`Allow` source on
 * this backend) and answers the `:id` cast's 422 instead.  Node, java, python
 * and .NET all guard this too.
 *
 * The guard is a `match :*` route at the EXACT static path, spliced in right
 * after the last real route for that path: the real routes still win for the
 * verbs they serve (declaration order), and every other verb lands on
 * `NotFoundController.not_found`, which computes `Allow` by asking
 * `Phoenix.Router.route_info/4` the same path under the other verbs — so the
 * header comes from the ROUTER, not from a second copy of the route table that
 * could drift.  (That action already excludes its OWN routes from the probe,
 * which is exactly what keeps these guard routes from reporting themselves as
 * an allowed method.)
 *
 * Only ONE-segment statics under an aggregate prefix are affected, matching the
 * shared rule in `src/ir/util/api-surface.ts`: `/articles/:id/history` and
 * `/articles/:id/can_publish` put a param IN FRONT of the static segment, so
 * nothing shadows them and a wrong verb there already reaches phoenix's own
 * miss.  Derived from the routes this router actually mounts rather than
 * re-derived from the IR, so a backend-specific route (a lifted `prepare`, a
 * workflow path) is covered by construction.
 */
function withStaticSubpathGuards(routes: readonly ApiRoute[]): RouterLine[] {
  const isStaticSubpath = (p: string): boolean => {
    const segs = p.split("/").filter((s) => s.length > 0);
    return segs.length === 2 && !segs[1]!.includes(":") && !segs[1]!.includes("*");
  };
  // The LAST index at which each guarded path appears — the guard must follow
  // every real route for it, or it would shadow one of them.
  const lastAt = new Map<string, number>();
  routes.forEach((r, i) => {
    if (isStaticSubpath(r.path)) lastAt.set(r.path, i);
  });
  if (lastAt.size === 0) return [...routes];
  const out: RouterLine[] = [];
  routes.forEach((r, i) => {
    out.push(r);
    if (lastAt.get(r.path) === i) out.push({ ...r, guard: true });
  });
  return out;
}

function renderVanillaRouter(
  appModule: string,
  apiRoutes: ApiRoute[],
  authEnabled: boolean,
  oidc: boolean,
  liveRoutes: LiveRoute[] = [],
  hasEmbeddedSpa = false,
  localeNegotiation = false,
): string {
  // Routes prefixed with `!root:` (e.g. the OpenAPI spec endpoint, the `/files`
  // object-store pair, and an explicit route whose `/api` slot an auto-derived
  // aggregate route already occupies) sit OUTSIDE the `/api` scope so they're
  // served at the router root (cross-backend alignment: every backend serves
  // `/openapi.json`).  They still pipe through `:api` for JSON content
  // negotiation — the Auth plug there already bypasses `/openapi.json`, so they
  // stay reachable without a token.  Bare paths splice into `scope "/api"`.
  const rootApiRoutes = apiRoutes.filter((r) => r.path.startsWith("!root:"));
  // `!sse:` — the realtime SSE stream (channels.md Part I).  It CANNOT ride the
  // `:api` pipeline: `plug :accepts, ["json"]` answers 406 to the
  // `Accept: text/event-stream` an `EventSource` sends.  Spliced into its own
  // `:sse` pipeline at the router root instead (the path already carries the
  // `/api` prefix, so the served URL is unchanged from the other backends').
  const sseRoutes = apiRoutes.filter((r) => r.path.startsWith("!sse:"));
  // `first` routes lead the `/api` scope.  Phoenix matches in declaration order
  // and the explicit-route emitter runs after the per-aggregate one, so a
  // user-declared `GET /api/orders/describe` appended behind the derived
  // `GET /api/orders/:id` would never match.  A stable partition, so every
  // other route keeps its insertion order and the emitted router is unchanged
  // for a system with no `first` route.
  const scoped = apiRoutes.filter(
    (r) => !r.path.startsWith("!root:") && !r.path.startsWith("!sse:"),
  );
  const webModule = `${appModule}Web`;
  // One `scope "/api"` per served api, in front of its own controllers.  An api
  // unit with a `first` route is mounted ahead of the others, so the route that
  // out-specifies a derived one is matched first, wherever the derived one lives;
  // the unit's own routes keep their relative order.
  const unitsOf = new Map<string, ApiRoute[]>();
  for (const r of [...scoped.filter((r) => r.first), ...scoped.filter((r) => !r.first)]) {
    const api = r.api ?? IMPLICIT_API;
    unitsOf.set(api, [...(unitsOf.get(api) ?? []), r]);
  }
  const units = [...unitsOf].sort(
    ([, a], [, b]) => Number(b.some((r) => r.first)) - Number(a.some((r) => r.first)),
  );
  const routeBlock = (routes: readonly ApiRoute[]): string =>
    withStaticSubpathGuards(routes)
      .map((r) =>
        r.guard
          ? // The unit's scope prefixes every controller alias, so the platform
            // controller sits in an unaliased scope of its own.
            `    scope "/", alias: false do
      match :*, "${r.path}", ${webPlatformModule(webModule, "NotFoundController")}, :not_found
    end`
          : `    ${r.method} "${r.path}", ${r.controller}, ${r.action}`,
      )
      .join("\n");
  const apiScopes =
    units.length === 0
      ? `  scope "/api", ${webModule} do
    pipe_through :api
  end
`
      : units
          .map(
            ([api, routes]) => `  scope "/api", ${apiNamespace(webModule, api)} do
    pipe_through :api
${routeBlock(routes)}
  end
`,
          )
          .join("\n");
  const rootApiLines = rootApiRoutes
    .map((r) => {
      const path = r.path.slice("!root:".length);
      return `    ${r.method} "${path}", ${appModule}Web.${r.controller}, ${r.action}`;
    })
    .join("\n");
  const rootApiScope = rootApiLines
    ? `
  scope "/" do
    pipe_through :api
${rootApiLines}
  end
`
    : "";
  // Auth plug — populates `conn.assigns.current_user` from the Bearer JWT so
  // principal (tenancy) filters can scope reads by the actor, and 401s a
  // request that carries no valid credentials.  Shared by the `:api` and
  // `:sse` pipelines, so the split below cannot drift into an auth hole.
  const authApiPlug = authEnabled ? `\n    plug ${appModule}Web.Platform.Auth` : "";
  // The SSE pipeline runs no `:accepts` negotiation (see above) — that split is
  // the ONLY reason it exists, since `plug :accepts, ["json"]` answers 406 to
  // the `Accept: text/event-stream` an `EventSource` sends.  It DOES carry the
  // same Auth plug: an `auth: required` deployable must not serve an
  // unauthenticated stream, and an untenanted broadcast event carries its FULL
  // payload on this wire (only tenant-scoped events degrade to a refetch
  // ticket).  Hono mounts `/api/realtime` behind `authMiddleware` and python's
  // `AuthMiddleware` covers it — both 401 without credentials — so this is
  // parity, not a Phoenix-specific restriction.  (An earlier comment here
  // claimed those two streams were "likewise unauthenticated".  They are not.)
  const sseLines = sseRoutes
    .map((r) => {
      const path = r.path.slice("!sse:".length);
      return `    ${r.method} "${path}", ${appModule}Web.${r.controller}, ${r.action}`;
    })
    .join("\n");
  const sseBlock = sseLines
    ? `
  pipeline :sse do
    plug :fetch_query_params${authApiPlug}
  end

  scope "/" do
    pipe_through :sse
${sseLines}
  end
`
    : "";
  // LiveView spine: a `:browser` pipeline (session + live-flash + root
  // layout + CSRF/secure headers) and a `live_session :default` wrapping
  // the live routes so the `${appModule}Web.Nav` on_mount hook assigns
  // `@current_path` on every page (the sidebar reads it).  Live module
  // names strip the leading `${appModule}Web.` since they sit inside a
  // `scope "/", ${appModule}Web` block.  Emitted only when the deployable
  // mounts a HEEx `ui:`.
  const hasLiveView = liveRoutes.length > 0;
  const liveLines = liveRoutes
    .map((r) => {
      const local = r.liveModule.startsWith(`${webModule}.`)
        ? r.liveModule.slice(webModule.length + 1)
        : r.liveModule;
      return `      live ${JSON.stringify(r.route)}, ${local}`;
    })
    .join("\n");
  // Seed the Phoenix session's `current_user` so LiveAuth.on_mount can gate
  // LiveViews: under OIDC from the verified `session` cookie (the `auth: ui`
  // frontend guard); under the dev stub from an `x-dev-claims` header,
  // when one is sent (LiveAuth's dev_user fallback covers the rest).  Runs
  // right after `:fetch_session`.
  const browserAuthPlug = authEnabled
    ? `\n    plug ${webModule}.Platform.${oidc ? "BrowserAuth" : "DevBrowserAuth"}`
    : "";
  // The locale plug runs right after the session loads (it stores the result in
  // it) and before the root layout renders `<html lang dir>`.
  const localePlug = localeNegotiation ? `\n    plug ${webModule}.LocalePlug` : "";
  const browserPipeline = hasLiveView
    ? `
  pipeline :browser do
    plug :accepts, ["html"]
    plug :fetch_session${localePlug}${browserAuthPlug}
    plug :fetch_live_flash
    plug :put_root_layout, html: {${webModule}.Layouts, :root}
    plug :protect_from_forgery
    plug :put_secure_browser_headers
  end
`
    : "";
  // Under auth, LiveAuth.on_mount runs FIRST — it gates the LiveView (halting +
  // redirecting to the login handshake when the session carries no principal)
  // and assigns `@current_user`; Nav then adds `@current_path`.  Without auth,
  // Nav alone.  This is the `auth: ui` guard for the Phoenix-LiveView frontend.
  const localeHook = localeNegotiation ? `${webModule}.LocaleHook, ` : "";
  const liveOnMount = authEnabled
    ? `[${localeHook}${webModule}.LiveAuth, ${webModule}.Nav]`
    : `[${localeHook}${webModule}.Nav]`;
  const liveScope = hasLiveView
    ? `
  scope "/", ${webModule} do
    pipe_through :browser

    live_session :default, on_mount: ${liveOnMount} do
${liveLines}
    end
  end
`
    : "";
  // (`authApiPlug` — the :api / :sse Auth plug — is defined above, next to the
  // `:sse` pipeline it also feeds.)
  // `/api/auth/me` session probe (+ OIDC login/callback/logout handshake when an
  // `auth { oidc }` block is present).  Piped through :api so the Auth plug
  // verifies the principal first.
  const handshakeRoutes = oidc
    ? `
    get "/login", Platform.AuthController, :login
    get "/callback", Platform.AuthController, :callback
    post "/refresh", Platform.AuthController, :refresh
    get "/logout", Platform.AuthController, :logout`
    : "";
  const authScope = authEnabled
    ? `
  scope "${AUTH_BASE_PATH}", ${appModule}Web do
    pipe_through :api

    get "/me", Platform.AuthController, :me${handshakeRoutes}
  end
`
    : "";
  // Embedded-SPA host: an `:spa` browser-html pipeline + a `/app` scope whose
  // catch-all serves the SPA's `index.html` for client-side deep-links
  // (Plug.Static in the endpoint serves real asset files first, so this fires
  // only for app routes), plus a `/` → `/app` redirect so the container root
  // lands on the app.  Emitted only for a `hosts:` deployable.
  const spaPipeline = hasEmbeddedSpa
    ? `
  pipeline :spa do
    plug :accepts, ["html"]
  end
`
    : "";
  const spaScope = hasEmbeddedSpa
    ? `
  scope "/", ${appModule}Web do
    pipe_through :spa

    get "/", SpaController, :redirect_to_app
    get "/app", SpaController, :index
    get "/app/*path", SpaController, :index
  end
`
    : "";
  return `# Auto-generated.
defmodule ${appModule}Web.Router do
  use ${appModule}Web, :router
${browserPipeline}${spaPipeline}
  pipeline :api do
    plug :accepts, ["json"]${authApiPlug}
  end

  scope "/health" do
    get "/", ${webPlatformModule(`${appModule}Web`, "HealthController")}, :liveness
  end

  scope "/ready" do
    get "/", ${webPlatformModule(`${appModule}Web`, "HealthController")}, :readiness
  end

  scope "/metrics" do
    get "/", ${webPlatformModule(`${appModule}Web`, "MetricsController")}, :index
  end

  # Dev-only state reset for the emitted e2e suite (src/util/test-reset.ts).
  # Outside :api on purpose — infra, like the probes above, so an auth-bearing
  # system's e2e suite need not mint a principal just to empty a table.  Not
  # an auth bypass: the controller requires ${RUNTIME_ENV.testReset}=1 plus the
  # ${RUNTIME_ENV.testResetToken} secret in the ${RUNTIME_HEADERS.testResetToken} header.
  scope "${TEST_RESET_PATH}" do
    post "/", ${webPlatformModule(`${appModule}Web`, "TestResetController")}, :reset
  end
${rootApiScope}${sseBlock}${liveScope}${authScope}${spaScope}
${apiScopes}
  # Framework 404 — a path no route matched, or a verb an existing path does
  # not serve (phoenix's router raises NoRouteError for both).  Declared LAST
  # so it fires only when nothing above did.
  #
  # It exists to own the CONTENT TYPE.  The ErrorJSON view already renders the
  # RFC 7807 body, but phoenix renders it through the \`json\` format, whose
  # MIME type is \`application/json\`, and render_errors exposes no knob for
  # that — a controller is the only place \`application/problem+json\` can be
  # set.  So a
  # client that dispatches on the content type saw the API's one non-problem
  # error response here, at the single point every mistyped request lands.
  scope "/" do
    match :*, "/*path", ${webPlatformModule(webModule, "NotFoundController")}, :not_found
  end
end
`;
}

/** The request paths of the routes that read no body, as the `path_info`
 *  patterns the body parser matches: a route parameter is a wildcard. */
function bodylessPathPatterns(routes: readonly ApiRoute[]): string[] {
  return [
    ...new Set(
      routes.map((r) => {
        const segments = r.path
          .split("/")
          .filter((s) => s !== "")
          .map((s) => (s.startsWith(":") ? ":_" : JSON.stringify(s)));
        return `{${JSON.stringify(r.method.toUpperCase())}, [${['"api"', ...segments].join(", ")}]}`;
      }),
    ),
  ];
}

function renderVanillaBodyParser(appModule: string, bodyless: readonly ApiRoute[]): string {
  const patterns = bodylessPathPatterns(bodyless);
  // `Plug.Parsers` runs in the ENDPOINT, before the router, so a body it cannot
  // read never reaches a generated controller.  It propagates to
  // `Phoenix.Endpoint.RenderErrors`, which owns TWO things we then cannot
  // control: the response FORMAT (rendering through `json`, whose MIME type is
  // `application/json` — not the `application/problem+json` every other error
  // on this API sends), and the dev/prod SWITCH (`debug_errors: true`, the
  // generated dev config, answers a full HTML debug page).
  //
  // Both are symptoms of the same thing: the fault is handled by phoenix's
  // machinery instead of by ours.  Rescuing inside a wrapper is the last point
  // where it is still ours — before RenderErrors exists as a concept — so one
  // change fixes the content type AND makes the answer identical in dev and
  // prod.  (Fixing `ErrorJSON`'s body left the content type wrong and the dev
  // HTML in place; routing error views through a `problem_json` format broke
  // negotiation for `Accept: */*`.  Both were downstream of the raise.)
  return `# Auto-generated.
defmodule ${appModule}Web.BodyParser do
  @moduledoc """
  \`Plug.Parsers\` with its failures answered by this app rather than by
  \`Phoenix.Endpoint.RenderErrors\` — see the RFC 7807 contract in
  docs/conformance-semantics.md.  Opts are \`Plug.Parsers\`' own.
  """
  @behaviour Plug

  @impl true
  def init(opts), do: Plug.Parsers.init(opts)

  # The request-body media-type contract every backend shares (RS-39), on the
  # API surface (a LiveView form post elsewhere is urlencoded by design):
  #
  #   * an EMPTY body with no Content-Type, or a JSON one, is \`{}\` — which is
  #     what \`Plug.Parsers\` already makes of it, so it passes through;
  #   * a body under a foreign Content-Type — or content with none — is the
  #     declared 415.  \`pass: ["*/*"]\` would otherwise hand it to the action
  #     unparsed, where a parameterless command never looks at it.  An empty
  #     body does not excuse a foreign media type: the caller declared it.
  #
  # A route whose action reads no body (a parameterless operation) answers any
  # request, whatever its content type or body: it skips the contract above.
  #
  # Multipart is the file-upload transport and passes through untouched.
  @body_methods ["POST", "PUT", "PATCH"]
  @bodyless [${patterns.join(", ")}]
  @json_media_type ~r/^application\\/([a-z\\-.]+\\+)?json(;\\s*[a-zA-Z0-9\\-]+=([^;]+))*$/i

  @impl true
  def call(%Plug.Conn{method: method, request_path: "/api/" <> _} = conn, opts)
      when method in @body_methods do
    cond do
      bodyless?(conn) -> Plug.Conn.fetch_query_params(conn)
      acceptable_media_type?(conn) -> parse(conn, opts)
      true -> unsupported_media_type(conn)
    end
  end

  def call(conn, opts), do: parse(conn, opts)

  defp bodyless?(%Plug.Conn{method: method, path_info: path_info}) do
    Enum.any?(@bodyless, fn {m, pattern} -> m == method and path_match?(pattern, path_info) end)
  end

  defp path_match?([], []), do: true
  defp path_match?([:_ | pattern], [_ | path]), do: path_match?(pattern, path)
  defp path_match?([segment | pattern], [segment | path]), do: path_match?(pattern, path)
  defp path_match?(_, _), do: false

  defp acceptable_media_type?(conn) do
    case Plug.Conn.get_req_header(conn, "content-type") do
      [content_type | _] ->
        Regex.match?(@json_media_type, content_type) or
          String.starts_with?(String.downcase(content_type), "multipart/")

      [] ->
        not has_content?(conn)
    end
  end

  defp has_content?(conn) do
    case Plug.Conn.get_req_header(conn, "content-length") do
      [length | _] -> String.trim(length) != "0"
      [] -> Plug.Conn.get_req_header(conn, "transfer-encoding") != []
    end
  end

  defp unsupported_media_type(conn) do
    send_problem(conn, ${exStatus("unsupported-media-type")}, ${exFixedDetail("unsupported-media-type")})
  end

  defp parse(conn, opts) do
    Plug.Parsers.call(conn, opts)
  rescue
    e in [
      Plug.Parsers.ParseError,
      Plug.Parsers.UnsupportedMediaTypeError,
      Plug.Parsers.RequestTooLargeError
    ] ->
      status = Plug.Exception.status(e)

      # The exception message names the decoder and echoes the raw input, so it
      # is neither safe nor portable as a \`detail\`.  400 gets the one wording
      # every backend sends for this fault; the rest get the reason phrase.
      detail =
        if status == ${exStatus("malformed-body")},
          do: ${exFixedDetail("malformed-body")},
          else: Plug.Conn.Status.reason_phrase(status)

      # \`conn\` here is the one from BEFORE the parser ran: the adapter state
      # the parser advanced while reading the body was lost with the raise.
      # Left on a keep-alive connection, the server would then "drain" a body
      # it already read — consuming the head of the client's NEXT request off
      # the socket, which then arrives as \`OST /api/…\` and is refused.
      # Closing the connection after this answer is the only state that is
      # true whatever the parser had read.
      conn
      |> Plug.Conn.put_resp_header("connection", "close")
      |> send_problem(status, detail)
  end

  defp send_problem(conn, status, detail) do
    body =
      Jason.encode!(%{
        type: "about:blank",
        title: Plug.Conn.Status.reason_phrase(status),
        status: status,
        detail: detail,
        instance: conn.request_path,
        code: ${webPlatformModule(`${appModule}Web`, "ProblemDetails")}.framework_code(status)
      })

    conn
    |> Plug.Conn.put_resp_content_type("application/problem+json")
    |> Plug.Conn.send_resp(status, body)
    |> Plug.Conn.halt()
  end
end
`;
}

function renderVanillaFaultHandler(appModule: string, savePrecondition = false): string {
  // ── the app-global RFC 7807 floor ────────────────────────────────────────
  //
  // The four non-elixir backends install an APP-GLOBAL unhandled-exception
  // handler — `app.onError` (hono), `DomainExceptionFilter` (.NET),
  // `ApiExceptionAdvice` (java), `install_error_handlers` (python) — so ANY
  // unmodelled fault, on any route, in any system, answers the RFC 7807
  // envelope.  Vanilla Phoenix has no such floor of its own: the sanitized arm
  // inside the `respond/2` dispatchers that `workflow-execution-emit` /
  // `explicit-handlers-emit` render covers only those routes, so without this
  // a plain CRUD system's controller raise falls through to the framework — an
  // HTML debug page in dev (`debug_errors: true`), and in prod a body rendered
  // through `Phoenix.Endpoint.RenderErrors` under `application/json`, with the
  // exception's own message as `detail`.  Three ways to violate the contract on
  // the most common system shape.
  //
  // This is the mirror of node's ROOT `app.onError`: the floor sits at the
  // outermost point that still belongs to this app, and the per-router /
  // per-dispatcher arms stay as REFINEMENTS above it — a workflow's `respond/2`
  // still answers its own ladder; this only catches what nothing else did.
  //
  // WHY A WRAPPER PLUG.  `Plug.Builder` compiles `plug A` / `plug B` into
  // `B.call(A.call(conn))`, so a plug listed in the endpoint cannot rescue the
  // plugs that come AFTER it — a wrapping plug has to invoke the rest itself.
  // That is the same reason `BodyParser` wraps `Plug.Parsers` rather than
  // sitting in front of it, and it buys the same two properties: the content
  // type is ours (`render_errors` exposes no knob for it, and its `json` format
  // is `application/json`), and dev and prod answer IDENTICALLY, because
  // `Plug.Debugger` never sees an exception we already turned into a response.
  //
  // Faults raised by the endpoint plugs ABOVE this one (`Plug.RequestId`,
  // `Plug.Session`, `Plug.Head`, …) still reach `RenderErrors` — nothing in a
  // plug pipeline can wrap what runs before it.  They are framework plugs on a
  // request that has not reached this app's code yet, and `ErrorJSON` renders
  // the same 7807 members for them (the content type is the residue).  The
  // parsers, the one such plug that fails on ordinary bad input, are already
  // covered by `BodyParser`.
  return `# Auto-generated.
defmodule ${appModule}Web.FaultHandler do
  @moduledoc """
  The app-global RFC 7807 floor — see the contract in
  docs/conformance-semantics.md.

  Mounts the router and answers ANY fault below it with the same
  ProblemDetails envelope every modelled error on this API answers, under
  \`application/problem+json\`.  A route that maps the fault itself (a
  workflow's \`respond/2\`, an aggregate controller's rescue clauses) answers
  first and never reaches here; this is what the rest of the app inherits.
  """
  @behaviour Plug

  require Logger

  alias ${webPlatformModule(`${appModule}Web`, "ProblemDetails")}

  @impl true
  def init(opts), do: opts

  @impl true
  def call(conn, _opts) do
    ${appModule}Web.Router.call(conn, ${appModule}Web.Router.init([]))
  rescue
    # \`Phoenix.Router\`'s dispatch wraps a raise from a controller or pipeline
    # plug in a \`WrapperError\` carrying the conn AS IT WAS at the raise — the
    # one with the request id and any response headers already put.  Prefer it.
    #
    # \`e.kind\`, not a hardcoded \`:error\`: a WrapperError also wraps a THROW or
    # an EXIT (\`kind: :throw | :exit\`), and the kind is load-bearing twice
    # below — \`Exception.format/3\` formats a thrown term as an exception and
    # garbles the log line, and the already-sent re-raise
    # (\`:erlang.raise(kind, …)\`) would convert an exit into an error and lose
    # the original failure signal.
    e in Plug.Conn.WrapperError ->
      handle(e.conn || conn, e.kind, e.reason, e.stack)

    e ->
      handle(conn, :error, e, __STACKTRACE__)
  catch
    # A throw or an exit (an \`Ecto\` pool checkout timeout is the common one)
    # is just as unmodelled as a raise, and reaches the wire the same way.
    kind, reason ->
      handle(conn, kind, reason, __STACKTRACE__)
  end

  defp handle(conn, kind, reason, stack) do
    # The operator keeps everything; the caller gets none of it.  This is the
    # only place the fault is recorded in full, because the sanitized detail
    # below deliberately carries nothing about it.
    Logger.error(Exception.format(kind, reason, stack))

    status = status_for(kind, reason)

    # A response already on the wire cannot be replaced — a chunked SSE stream
    # that raises mid-send is past the point where an envelope is possible.
    # Re-raise so the framework tears the connection down instead of us
    # crashing on \`Plug.Conn.AlreadySentError\` and losing the original fault.
    if conn.state in [:unset, :set, :set_chunked, :set_file] do
      respond(conn, status, reason)
    else
      :erlang.raise(kind, reason, stack)
    end
  end

  # An \`extern\` operation whose hand-written body was never filled in: the
  # stub's own message names the file to fill in; it goes to the server log and
  # the response carries the fixed sentence.
  defp respond(conn, ${exStatus("not-implemented")}, %${kernelModule(appModule, "NotImplementedError")}{}) do
    ProblemDetails.problem_response(conn, ${exStatus("not-implemented")}, ${exTitle("not-implemented")}, ${exFixedDetail("not-implemented")}, ${exCode("not-implemented")})
  end

  # An \`If-Match\` header that names no version is a client error with its own
  # sentence, not the generic unparseable-body one.
  defp respond(conn, ${exStatus("malformed-if-match")}, %${kernelModule(appModule, "MalformedIfMatchError")}{message: message}) do
    ProblemDetails.problem_response(conn, ${exStatus("malformed-if-match")}, ${exTitle("malformed-if-match")}, message, ${exCode("malformed-if-match")})
  end

${
  savePrecondition
    ? `  # A guarded write found the stored row no longer satisfying a save-time
  # \`precondition\`: the declared error's own problem document, at the status
  # the api's \`httpStatus\` map resolved.
  defp respond(conn, _status, %${kernelModule(appModule, "SavePreconditionError")}{error: error}) do
    {status, type, title, detail, code} = ${kernelModule(appModule, "SavePreconditionError")}.problem(error)
    trace_id = conn |> Plug.Conn.get_resp_header("x-request-id") |> List.first("")

    body =
      Jason.encode!(%{
        type: type,
        title: title,
        status: status,
        detail: detail,
        instance: conn.request_path,
        code: code
      })

    conn
    |> Plug.Conn.put_resp_content_type("application/problem+json")
    |> Plug.Conn.put_resp_header("x-request-id", trace_id)
    |> Plug.Conn.send_resp(status, body)
  end

`
    : ""
}  # An error the server did not model is a SERVER fault, and its
  # message names modules, SQL text, hosts and connection strings.  The wire
  # gets the one sanitized literal all five backends send; the log line above
  # got the truth.
  defp respond(conn, status, _reason) when status >= 500 do
    ${exInternalFallback()}
  end

  # A \`Plug.Exception\` that names a 4xx classified the request, not the server
  # (\`Ecto.NoResultsError\` -> 404, \`Phoenix.ActionClauseError\` -> 400).  Honour
  # the status; the reason phrase is the detail, sanitized by construction the
  # same way \`BodyParser\` sanitizes the parser faults.
  defp respond(conn, status, _reason) do
    phrase = Plug.Conn.Status.reason_phrase(status)
    ProblemDetails.problem_response(conn, status, phrase, phrase)
  end

  defp status_for(:error, %${kernelModule(appModule, "NotImplementedError")}{}), do: ${exStatus("not-implemented")}
  defp status_for(:error, %${kernelModule(appModule, "MalformedIfMatchError")}{}), do: ${exStatus("malformed-if-match")}
${
  savePrecondition
    ? `  defp status_for(:error, %${kernelModule(appModule, "SavePreconditionError")}{error: error}) do
    {status, _type, _title, _detail, _code} = ${kernelModule(appModule, "SavePreconditionError")}.problem(error)
    status
  end
`
    : ""
}  defp status_for(:error, %{__exception__: true} = e), do: Plug.Exception.status(e)
  defp status_for(_kind, _reason), do: 500
end
`;
}

function renderVanillaNotFoundController(appModule: string): string {
  return `# Auto-generated.
defmodule ${webPlatformModule(`${appModule}Web`, "NotFoundController")} do
  use ${appModule}Web, :controller

  @moduledoc """
  Catch-all for a request no route matched — an unknown path, or a verb an
  existing path does not serve.  Answers the same RFC 7807 envelope every
  domain error on this API answers, under \`application/problem+json\`.

  The two cases get different statuses.  A phoenix router keys on
  (method, path), so its miss carries no reason and both used to answer 404 —
  but RFC 9110 §15.5.6 reserves 405 for a resource that exists and does not
  serve the method, and the difference is what tells a caller to fix the verb
  rather than the URL.  \`Phoenix.Router.route_info/4\` separates them: ask the
  router the same path under the other verbs.
  """

  @probe_methods ~w(GET POST PUT PATCH DELETE)

  def not_found(conn, _params) do
    allow =
      Enum.filter(@probe_methods, fn method ->
        method != conn.method and serves?(method, conn)
      end)

    case allow do
      [] ->
        respond(conn, ${exStatus("no-route")}, ${exTitle("no-route")}, ${exSentence("no-route", "#{conn.method} #{conn.request_path}")})

      methods ->
        conn
        |> put_resp_header("allow", Enum.join(methods, ", "))
        |> respond(
          ${exStatus("method-not-allowed")},
          ${exTitle("method-not-allowed")},
          "method #{conn.method} is not supported for #{conn.request_path}"
        )
    end
  end

  # This controller IS the catch-all, registered for \`:*\`, so route_info
  # matches it for every method on every path.  Counting those would report an
  # \`Allow\` on all four other verbs for a URL that serves nothing — so the
  # module's own route is excluded and only a REAL one counts.
  defp serves?(method, conn) do
    case Phoenix.Router.route_info(${appModule}Web.Router, method, conn.request_path, conn.host) do
      :error -> false
      %{plug: __MODULE__} -> false
      _ -> true
    end
  end

  defp respond(conn, status, title, detail) do
    body =
      Jason.encode!(%{
        type: "about:blank",
        title: title,
        status: status,
        detail: detail,
        instance: conn.request_path,
        code: ${webPlatformModule(`${appModule}Web`, "ProblemDetails")}.framework_code(status)
      })

    conn
    |> put_resp_content_type("application/problem+json")
    |> send_resp(status, body)
  end
end
`;
}

/**
 * The dev-only state reset (`src/util/test-reset.ts`), Phoenix flavour.
 *
 * THE ONE PLACE THIS BACKEND DIVERGES FROM THE OTHER FOUR, and deliberately.
 * There the route is not REGISTERED unless the switch is on, so the path does
 * not exist at all.  A Phoenix router is COMPILED, and a release is built once
 * and run in whatever environment it lands in, so a `scope` cannot be added or
 * dropped by an environment variable read at boot — the route is always
 * defined and the ACTION refuses instead, answering the same 404 having
 * touched nothing.
 *
 * Opt-in only, never inferred from `MIX_ENV` (finding H-30): the action
 * answers 404 unless an operator sets BOTH `TEST_RESET=1` and a
 * `TEST_RESET_TOKEN`, and 403 unless the request's `x-test-reset-token`
 * header equals that token (`Plug.Crypto.secure_compare`, constant-time).
 * What is lost against node/python/.NET is only that the path exists to 404
 * at rather than being absent.
 */
function renderVanillaTestResetController(
  appModule: string,
  seedModules: readonly string[],
): string {
  const seedCalls =
    seedModules.length > 0
      ? `
    # The truncate took the seed marker with it, so this re-applies the
    # declared seed data: a reset restores the just-migrated-AND-seeded
    # state, not an empty database.
${seedModules.map((m) => `    ${m}.run()`).join("\n")}
`
      : "";
  return `# Auto-generated.
defmodule ${webPlatformModule(`${appModule}Web`, "TestResetController")} do
  use ${appModule}Web, :controller

  @moduledoc """
  Dev-only state reset for the generated \`e2e/\` suite.

  The suite calls this before its tests so a second run against the same
  database behaves like the first.

  Registered unconditionally because a Phoenix router is compiled, so the
  refusal lives in the action: unless ${TEST_RESET_ENV}=1 AND
  ${TEST_RESET_TOKEN_ENV} are set this answers 404, and without that token in
  the ${TEST_RESET_HEADER} header it answers 403, touching nothing either way.
  The suite for its part only SENDS the request when it holds the token and
  its target is a loopback address.
  """

  @doc "POST ${TEST_RESET_PATH} — truncate application tables, re-apply seeds."
  def reset(conn, _params) do
    case authorize(conn) do
      :ok ->
        do_reset(conn)

      {status, detail} ->
        conn
        |> put_status(status)
        |> json(%{status: Atom.to_string(status), detail: detail})
    end
  end

  defp do_reset(conn) do
    # Discovered at runtime, so this also reaches what the model does not
    # describe but the backend creates (the outbox, materialized
    # projections, the seed marker).  Every backend's migration ledger is
    # excluded — losing one replays the whole chain on the next boot.
    %{rows: rows} =
      Ecto.Adapters.SQL.query!(${appModule}.Repo, ${JSON.stringify(resetTableDiscoverySql(FROZEN_SYSTEM_TABLES))}, [])

    targets = Enum.map(rows, fn [schema, table] -> ~s("#{schema}"."#{table}") end)

    if targets != [] do
      # One statement for the whole set: CASCADE must see every table at once
      # or a foreign key makes the order significant, and RESTART IDENTITY
      # puts sequences back so a generated id is stable across runs.
      Ecto.Adapters.SQL.query!(
        ${appModule}.Repo,
        "truncate table " <> Enum.join(targets, ", ") <> " restart identity cascade",
        []
      )
    end
${seedCalls}
    json(conn, %{status: "reset", tables: length(targets)})
  end

  # 404 unless switched on by name WITH a token (never inferred from MIX_ENV);
  # 403 unless the request carries that token.
  defp authorize(conn) do
    expected = System.get_env("${TEST_RESET_TOKEN_ENV}") || ""

    cond do
      System.get_env("${TEST_RESET_ENV}") != "1" or expected == "" ->
        {:not_found,
         "state reset is disabled; set ${TEST_RESET_ENV}=1 and ${TEST_RESET_TOKEN_ENV} to enable it"}

      Plug.Crypto.secure_compare(given_token(conn), expected) ->
        :ok

      true ->
        {:forbidden, "missing or wrong reset token"}
    end
  end

  defp given_token(conn) do
    case get_req_header(conn, "${TEST_RESET_HEADER}") do
      [token | _] -> token
      [] -> ""
    end
  end
end
`;
}

function renderVanillaHealthController(appModule: string): string {
  return `# Auto-generated.
defmodule ${webPlatformModule(`${appModule}Web`, "HealthController")} do
  use ${appModule}Web, :controller

  @moduledoc """
  Liveness and readiness probes — parity with the other backends and with
  the k8s chart, which probes /health for liveness and /ready for readiness.

  GET /health — cheap liveness check; always 200 while the BEAM is running.
  GET /ready  — DB-aware readiness check; 503 when the database is unreachable.
  """

  @doc "GET /health — liveness probe (no DB dependency)."
  def liveness(conn, _params) do
    json(conn, %{status: "ok"})
  end

  @doc "GET /ready — readiness probe (pings the database via Ecto)."
  def readiness(conn, _params) do
    try do
      Ecto.Adapters.SQL.query!(${appModule}.Repo, "SELECT 1", [])
      json(conn, %{status: "ready"})
    rescue
      _ ->
        conn
        |> put_status(:service_unavailable)
        |> json(%{status: "not_ready"})
    end
  end
end
`;
}

function renderVanillaMetricsController(appModule: string): string {
  return `# Auto-generated.
defmodule ${webPlatformModule(`${appModule}Web`, "MetricsController")} do
  use ${appModule}Web, :controller

  @moduledoc """
  Prometheus scrape target — the text exposition of the
  \`TelemetryMetricsPrometheus.Core\` aggregator started in
  \`${platformModule(appModule, "Telemetry")}\` (the HTTP counter/histogram fed by the Phoenix
  endpoint telemetry event).  Parity with the other backends' GET /metrics.
  """

  @doc "GET /metrics — Prometheus text exposition."
  def index(conn, _params) do
    conn
    |> put_resp_content_type("text/plain")
    |> send_resp(200, TelemetryMetricsPrometheus.Core.scrape())
  end
end
`;
}

function renderVanillaSpaController(appName: string, appModule: string): string {
  // Embedded-SPA fallback controller (a `hosts:` React/Vue/Svelte ui).
  // Plug.Static (endpoint, at `/app`) serves the built bundle's real asset
  // files; this serves `index.html` for every client-side deep-link so the
  // SPA router takes over, and redirects the container root to `/app`.
  // `Application.app_dir/2` resolves the release-packaged bundle path
  // (`priv/static/app/index.html`) at runtime.
  return `# Auto-generated.
defmodule ${appModule}Web.SpaController do
  use ${appModule}Web, :controller

  @moduledoc """
  Serves the embedded client-side SPA (a \`hosts:\` React/Vue/Svelte ui).

  GET /          — redirect to the SPA mount point (/app).
  GET /app, /app/* — serve the SPA shell (index.html) so client-side
    routing resolves; Plug.Static serves real asset files first.
  """

  @doc "GET / — redirect the container root to the SPA."
  def redirect_to_app(conn, _params) do
    redirect(conn, to: "/app")
  end

  @doc "GET /app/* — serve the SPA shell so client-side routing resolves."
  def index(conn, _params) do
    conn
    |> put_resp_header("content-type", "text/html; charset=utf-8")
    |> send_file(200, Application.app_dir(:${appName}, "priv/static/app/index.html"))
  end
end
`;
}

function renderVanillaErrorJson(appModule: string): string {
  // The FRAMEWORK error view — what Phoenix renders when a request never
  // reaches a controller (`Phoenix.Router.NoRouteError` for an unknown path or
  // a verb the route does not serve, a 500 from a crash below the pipeline).
  //
  // This is RFC 7807, the same envelope `ProblemDetails` gives every DOMAIN
  // error, because a client parses ONE error shape per API or it parses two.
  // Phoenix's scaffold default, `%{errors: %{detail: …}}`, would answer a
  // wrong verb with a shape that appears nowhere else on the API and satisfies
  // none of RS-9 (`type` present and "about:blank") — framework errors are
  // where the five backends diverge most, so this pins the envelope.
  //
  // `template` is "404.json" / "405.json" / "500.json"; the status prefix is
  // the authority for the numeric member, and `status_message_from_template`
  // gives the reason phrase ("Not Found").
  return `# Auto-generated.
defmodule ${webPlatformModule(`${appModule}Web`, "ErrorJSON")} do
  def render(template, assigns) do
    status = template |> String.split(".") |> hd() |> String.to_integer()
    title = Phoenix.Controller.status_message_from_template(template)

    %{
      type: "about:blank",
      title: title,
      status: status,
      detail: detail_for(status, assigns, title),
      instance: instance_for(assigns)
    }
  end

  # A >= 500 is the fault nobody modelled, and the exception's message
  # names modules, SQL text and hosts.  It gets the sanitized literal all five
  # backends send, never \`reason.message\`.  (\`${appModule}Web.FaultHandler\`
  # answers everything at or below the router, so what still renders here is a
  # fault in an endpoint plug above it — but the leak must not depend on which
  # of the two paths a request happened to take.)
  defp detail_for(status, _assigns, _title) when status >= 500, do: ${exFixedDetail("internal")}

  # Below 500, phoenix passes the raised exception when there is one; its
  # message is a better \`detail\` than the bare reason phrase ("no route found
  # for PUT /api/items").  Falls back to the phrase so the member is never
  # absent.
  defp detail_for(_status, %{reason: %{message: message}}, _title) when is_binary(message),
    do: message

  defp detail_for(_status, _assigns, title), do: title

  defp instance_for(%{conn: %{request_path: path}}) when is_binary(path), do: path
  defp instance_for(_assigns), do: nil
end
`;
}

/** HEEx arm of the error boundary — the DEAD-render (disconnected,
 *  pre-socket) error page.
 *  Sibling of `ErrorJSON` above, same minimal independent-module shape (a
 *  bare `render/2`, no template files, no `use <App>Web, :html` / CoreComponents
 *  coupling) so it needs nothing the LiveView spine doesn't already always
 *  carry once `hasLiveView` is true.  Markup is built as a plain string and
 *  wrapped in `Phoenix.HTML.raw/1` — returning the bare string would run it
 *  through `Phoenix.HTML.Safe`'s BitString impl, which HTML-ESCAPES it (every
 *  `<tag>` would render as literal text, not markup).
 *
 *  A >= 500 detail is never shown (mirrors `ErrorJSON`'s own
 *  `detail_for(status, _, _) when status >= 500` rule) — an exception message
 *  can name modules, SQL text and hosts, and a customer-facing error page is
 *  exactly the wrong place to leak them regardless of format. */
function renderVanillaErrorHtml(
  appModule: string,
  locale: { source: string; dir: string; negotiated: boolean },
): string {
  const web = `${appModule}Web`;
  // The page's language and direction are the request's negotiated locale (the
  // router's locale plug assigned it when it ran; otherwise `Accept-Language`
  // decides), else the source language.
  const localeFn = locale.negotiated
    ? `
  defp locale(assigns) do
    conn = assigns[:conn]

    tag =
      (conn && conn.assigns[:${RT.locale}]) ||
        ${web}.Locale.from_accept_language(
          conn && conn |> Plug.Conn.get_req_header("accept-language") |> List.first()
        ) || ${web}.Locale.source()

    {tag, ${web}.Locale.dir(tag)}
  end
`
    : `
  defp locale(_assigns), do: {${JSON.stringify(locale.source)}, ${JSON.stringify(locale.dir)}}
`;
  return `# Auto-generated.
defmodule ${webPlatformModule(web, "ErrorHTML")} do
  def render(template, assigns) do
    status = template |> String.split(".") |> hd() |> String.to_integer()
    title = Phoenix.Controller.status_message_from_template(template)
    {lang, dir} = locale(assigns)

    Phoenix.HTML.raw("""
    <!DOCTYPE html>
    <html lang="#{lang}" dir="#{dir}">
      <head>
        <meta charset="utf-8" />
        <title>#{status} #{title}</title>
      </head>
      <body style="font-family: system-ui, sans-serif; padding: 2rem; color: #1f2937;">
        <h1 style="color: #b91c1c; margin: 0 0 0.5rem;">#{title}</h1>
        <p style="margin: 0;">#{status}</p>
      </body>
    </html>
    """)
  end
${localeFn}end
`;
}

function renderVanillaConfig(
  appName: string,
  appModule: string,
  swooshSmtpOnly = false,
  usesOban = false,
  oidc = false,
  hasLiveView = false,
  sourceLocale: string = DEFAULT_SOURCE_LOCALE,
): string {
  // gettext resolves a message in its default locale, `en` unless configured.
  const gettextConfig =
    sourceLocale === DEFAULT_SOURCE_LOCALE
      ? ""
      : `\nconfig :gettext, :default_locale, ${JSON.stringify(sourceLocale)}\n`;
  // OIDC only: joken_jwks fetches the issuer's JWKS through Tesla, whose
  // default adapter is Hackney (which we don't depend on) — left unset the
  // fetch raises `Tesla.Adapter.Hackney.call/2 is undefined`, the signer cache
  // never populates, and every token 401s.  Pin Tesla to OTP's built-in
  // `:httpc` (the same client the OIDC handshake uses, backed by the declared
  // `:inets`/`:ssl`); the ssl opts verify the peer against the system CA store
  // for an https issuer and are ignored for a plain-http (dev) one.
  const teslaConfig = oidc
    ? `\nconfig :tesla,
  adapter: {Tesla.Adapter.Httpc, [ssl: [verify: :verify_peer, cacerts: :public_key.cacerts_get()]]}\n`
    : "";
  // gen_smtp-backed Swoosh (the smtp mailer) needs no HTTP API client; disable
  // the default so `:swoosh` boots without hackney.  Omitted entirely when no
  // smtp-only mailer is present, so a mailer-free app's config is unchanged.
  const swooshConfig = swooshSmtpOnly
    ? `\n# smtp mailer (Swoosh.Adapters.SMTP via gen_smtp) uses no HTTP API client.\nconfig :swoosh, :api_client, false\n`
    : "";
  // Durable timerSource (cron:) support — the Oban instance the scheduler
  // GenServers enqueue onto.  Omitted when no cron timer is owned.
  const obanConfig = usesOban ? renderObanConfig(appName, appModule) : "";
  return `import Config

config :${appName},
  ecto_repos: [${appModule}.Repo],
  generators: [timestamp_type: ${exFrameworkTimestampType()}]
${swooshConfig}

config :${appName}, ${appModule}Web.Endpoint,
  url: [host: "localhost"],
  adapter: Bandit.PhoenixAdapter,
  render_errors: [
    formats: [json: ${webPlatformModule(`${appModule}Web`, "ErrorJSON")}${hasLiveView ? `, html: ${webPlatformModule(`${appModule}Web`, "ErrorHTML")}` : ""}],
    layout: false
  ],
  pubsub_server: ${appModule}.PubSub,
  live_view: [signing_salt: "${appName}_dev"]

config :phoenix, :json_library, Jason
${gettextConfig}${teslaConfig}${obanConfig}
# JSON Logger formatter — emits one structured JSON object per line so
# the cross-backend observability catalog envelope (event, request_id,
# method, path, status, duration_ms, …) is parseable upstream the same
# way Hono's pino and .NET's AddJsonConsole emit.  See
# ${platformFile(appName, "LogFormatter")}.
config :logger, :default_formatter,
  format: {${platformModule(appModule, "LogFormatter")}, :format},
  metadata: :all

# OpenTelemetry: a SERVER span opens per request (the RequestContext
# plug), threading trace_id/span_id onto Logger.metadata (log<->trace
# correlation).  A batch processor buffers spans; the OTLP exporter is turned
# ON in config/runtime.exs ONLY when a collector endpoint is set — default off
# here so a local boot makes no export attempt.  service.name is overridable by
# the OTEL_SERVICE_NAME env (the compose/k8s wiring sets it per deployable).
config :opentelemetry,
  span_processor: :batch,
  traces_exporter: :none

config :opentelemetry, :resource, service: %{name: "${appName}"}

import_config "#{config_env()}.exs"
`;
}

function renderVanillaDev(appName: string, appModule: string, devPort: number): string {
  return `import Config

# Honor DATABASE_URL when set (containerized dev + e2e harnesses point
# the app at a provisioned database / port), otherwise fall back to the
# local default.  Ecto rejects mixing \`url:\` with discrete host/database
# options, so exactly one branch configures the repo.
if url = System.get_env("DATABASE_URL") do
  config :${appName}, ${appModule}.Repo,
    url: url,
    show_sensitive_data_on_connection_error: true,
    pool_size: 10
else
  config :${appName}, ${appModule}.Repo,
    username: "postgres",
    password: "postgres",
    hostname: "localhost",
    database: "${appName}_dev",
    show_sensitive_data_on_connection_error: true,
    pool_size: 10
end

config :${appName}, ${appModule}Web.Endpoint,
  # The dev default is the deployable's declared port; PORT overrides it so
  # test harnesses and parallel dev workflows avoid port collisions.
  http: [ip: {127, 0, 0, 1}, port: String.to_integer(System.get_env("PORT") || "${devPort}")],
  check_origin: false,
  debug_errors: true,
  secret_key_base: "ZqJBpdEaAxQpgK0d63NydhxsP2VrZLgJ6mhJrShdWf6mYLRVy6Iuc1FdN5lW9bz9"
`;
}

function renderVanillaProd(appName: string, appModule: string): string {
  return `import Config

# Start the Phoenix endpoint's HTTP server in a release (a \`mix release\`
# doesn't run \`mix phx.server\`, so without this the released container boots
# but never listens — and the k8s readiness probe never passes).
config :${appName}, ${appModule}Web.Endpoint, server: true

# The database url and secret key base are read at runtime from environment
# variables via config/runtime.exs.
`;
}

function renderVanillaRuntime(appName: string, appModule: string): string {
  return `import Config

if config_env() == :prod do
  database_url =
    System.get_env("DATABASE_URL") ||
      raise """
      environment variable DATABASE_URL is missing.
      For example: ecto://USER:PASS@HOST/DATABASE
      """

  config :${appName}, ${appModule}.Repo,
    url: database_url,
    pool_size: String.to_integer(System.get_env("POOL_SIZE") || "10")

  secret_key_base =
    System.get_env("SECRET_KEY_BASE") ||
      raise """
      environment variable SECRET_KEY_BASE is missing.
      """

  host = System.get_env("PHX_HOST") || "example.com"
  port = String.to_integer(System.get_env("PORT") || "4000")

  # The IPv6 wildcard with v6only off serves IPv4 too (k8s probes dial the
  # pod's IPv4 address) — but only a kernel with IPv6 can open it: on a host
  # booted without IPv6 the listener fails with eafnosupport, so bind the IPv4
  # wildcard there.
  # (ipv6_v6only is an IPv6-socket option: on the IPv4 bind it is einval.)
  {bind_ip, bind_opts} =
    if File.exists?("/proc/net/if_inet6"),
      do: {{0, 0, 0, 0, 0, 0, 0, 0}, [ipv6_v6only: false]},
      else: {{0, 0, 0, 0}, []}

  config :${appName}, ${appModule}Web.Endpoint,
    url: [host: host, port: 443, scheme: "https"],
    http: [
      ip: bind_ip,
      port: port,
      thousand_island_options: [transport_options: bind_opts]
    ],
    secret_key_base: secret_key_base

  # Runtime log-level knob, same contract as the other backends: LOG_LEVEL
  # (default "info"), case-insensitive trace/debug/info/warn/error, anything
  # else falls back to info.  Elixir has no :trace, and Ecto logs every SQL
  # statement at :debug, so :info keeps queries out of the production stream.
  log_level =
    case String.downcase(System.get_env("LOG_LEVEL") || "info") do
      "trace" -> :debug
      "debug" -> :debug
      "warn" -> :warning
      "warning" -> :warning
      "error" -> :error
      _ -> :info
    end

  config :logger, level: log_level
end

# OpenTelemetry export: turn the OTLP/HTTP exporter ON only when a
# collector endpoint is set (the compose stack points it at the bundled jaeger
# collector).  Applies in every env — spans are always created (so trace_id
# rides the logs), but exported only here.  http/protobuf on the standard OTLP
# HTTP port; the exporter appends /v1/traces.
if otlp_endpoint = System.get_env("OTEL_EXPORTER_OTLP_ENDPOINT") do
  config :opentelemetry, traces_exporter: :otlp

  config :opentelemetry_exporter,
    otlp_protocol: :http_protobuf,
    otlp_endpoint: String.trim_trailing(otlp_endpoint, "/")
end
`;
}

function renderVanillaTest(appName: string, appModule: string, oidc: boolean): string {
  // `mix test` has no issuer: the generated tests build their principal from a
  // claims map (`Auth.as_principal/1`), so the JWKS strategy — which fetches the
  // issuer's keys synchronously at start — stays off under `:test`, and so
  // does the boot check of the env-bound auth settings.
  const jwks = oidc
    ? `\nconfig :${appName}, :start_jwks_strategy, false\nconfig :${appName}, :require_auth_env, false\n`
    : "";
  return `import Config

config :${appName}, ${appModule}.Repo,
  username: "postgres",
  password: "postgres",
  hostname: "localhost",
  database: "${appName}_test#{System.get_env("MIX_TEST_PARTITION")}",
  pool: Ecto.Adapters.SQL.Sandbox,
  pool_size: 10

config :${appName}, ${appModule}Web.Endpoint,
  http: [ip: {127, 0, 0, 1}, port: 4002],
  secret_key_base: "ZqJBpdEaAxQpgK0d63NydhxsP2VrZLgJ6mhJrShdWf6mYLRVy6Iuc1FdN5lW9bz9",
  server: false

config :logger, level: :warning

config :phoenix, :plug_init_mode, :runtime
${jwks}`;
}

/** The one boot line saying whether the dev-stub login is on — an
 *  `auth: required` system with no `auth { oidc }` block. */
/** The model binds these auth settings to env(…), so there is no fallback:
 *  the release refuses to boot without them (a raise in \`start/2\` fails the
 *  application, and the VM exits non-zero) rather than answer every request
 *  with a 401. */
function elixirBootRequiredAuth(
  appName: string,
  required: readonly BootRequiredSetting[],
): string[] {
  if (required.length === 0) return [];
  const rows = required
    .map(
      (r) => `{${JSON.stringify(r.setting)}, [${r.vars.map((v) => JSON.stringify(v)).join(", ")}]}`,
    )
    .join(", ");
  return [
    "# The model binds these auth settings to env(…), so there is no fallback:",
    "# refuse to boot without them rather than answer every request with a 401.",
    "# (`mix test` turns the check off: its principals come from claims maps.)",
    `for {setting, vars} <- [${rows}],`,
    `    Application.get_env(:${appName}, :require_auth_env, true) do`,
    '  if Enum.all?(vars, &(System.get_env(&1) in [nil, ""])) do',
    '    Logger.error("config_missing", event: "config_missing", setting: setting, vars: Enum.join(vars, ", "))',
    '    raise "missing required auth setting #{setting}: set #{Enum.join(vars, " or ")}"',
    "  end",
    "end",
  ];
}

function devAuthBootLog(): string[] {
  const disabled = renderPhoenixLogCall("authDevStubDisabled", [
    { name: "reason", valueExpr: JSON.stringify(DEV_AUTH_DISABLED_LOG) },
  ]);
  return [
    `if System.get_env("${DEV_AUTH_ENV}") == "1",`,
    `  do: ${renderPhoenixLogCall("authDevStubRegistered")},`,
    `  else: ${disabled}`,
  ];
}
