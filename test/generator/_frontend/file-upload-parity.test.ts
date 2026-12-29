// The standalone `FileUpload { bind: doc }` on Vue, Svelte, Angular and
// Flutter: a file input that POSTs the chosen file as multipart and writes the
// returned `FileRef` back through the page-state setter.  React's upload, in a
// create form and standalone, is `react/file-upload.test.ts`.
//
// The upload PATH is not a constant this test or the frontend emitter supplies.  It is read off the node backend's own
// emitted route table in the same generation (`app.post("/api/files", …)`), and
// every frontend upload site must POST to exactly that path — a frontend that
// uploads to a path the backend does not mount is a guaranteed 404 that no
// per-target string pin can see.
//
// Vacuity guards: each target must yield at least one upload site, and the backend must mount exactly one upload route.

import { describe, expect, it } from "vitest";
import { API_BASE_PATH } from "../../../src/util/api-base.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

interface Target {
  readonly id: string;
  readonly platform: string;
  readonly design?: string;
  readonly framework?: string;
  /** Emitted page carrying the standalone FileUpload. */
  readonly uploaderFile: string;
  /** The generated API client, when the target has a TS one. */
  readonly clientFile?: string;
  /** The upload result is written through the `doc` state. */
  readonly uploaderWriteBack: RegExp;
}

const TARGETS: readonly Target[] = [
  {
    id: "vue/vuetify",
    platform: "web",
    framework: "vue",
    design: "vuetify",
    uploaderFile: "web/src/pages/uploader.vue",
    clientFile: "web/src/api/client.ts",
    uploaderWriteBack: /setDoc\(await api\.uploadFile\(file\)\)/,
  },
  {
    id: "vue/shadcnVue",
    platform: "web",
    framework: "vue",
    design: "shadcnVue",
    uploaderFile: "web/src/pages/uploader.vue",
    clientFile: "web/src/api/client.ts",
    uploaderWriteBack: /setDoc\(await api\.uploadFile\(file\)\)/,
  },
  {
    id: "svelte/shadcnSvelte",
    platform: "web",
    framework: "svelte",
    design: "shadcnSvelte",
    uploaderFile: "web/src/routes/(app)/upload/+page.svelte",
    clientFile: "web/src/lib/api/client.ts",
    uploaderWriteBack: /doc = await api\.upload\("[^"]+", fd\)/,
  },
  {
    id: "svelte/flowbite",
    platform: "web",
    framework: "svelte",
    design: "flowbite",
    uploaderFile: "web/src/routes/(app)/upload/+page.svelte",
    clientFile: "web/src/lib/api/client.ts",
    uploaderWriteBack: /doc = await api\.upload\("[^"]+", fd\)/,
  },
  ...(["angularMaterial", "primeng", "spartanNg"] as const).map(
    (design): Target => ({
      id: `angular/${design}`,
      platform: "web",
      framework: "angular",
      design,
      uploaderFile: "web/src/app/pages/uploader.component.ts",
      clientFile: "web/src/api/client.ts",
      uploaderWriteBack:
        /\(change\)="onFileUploadTo\(\$event, doc\)"[\s\S]*sig\.set\(await api\.uploadFile\(file\)\)/,
    }),
  ),
  {
    id: "flutter",
    platform: "flutter",
    framework: "flutter",
    uploaderFile: "web/lib/pages/uploader_page.dart",
    uploaderWriteBack: /setDoc\(FileRef\.fromJson\(/,
  },
];

const SRC = (t: Target) =>
  bindUiApis(`
system Docs {
  api DocsApi has routes(of: Media)
  subdomain Media {
    context Documents has handlers {
      aggregate Attachment has crud {
        title: string
        attachment: File
      }
    }
  }
  storage db { type: postgres }
  storage blobs { type: localDisk }
  resource docState { for: Documents, kind: state, use: db }
  resource docFiles { for: Documents, kind: objectStore, use: blobs }
  ui WebApp {
    ${t.framework ? `framework: ${t.framework}` : ""}
    page Uploader {
      route: "/upload"
      state { doc: File }
      body: Stack { Heading { "Upload", level: 1 }, FileUpload { "Doc", bind: doc } }
    }
  }
  deployable api { platform: node contexts: [Documents] dataSources: [docState, docFiles] serves: DocsApi port: 3000 }
  deployable web { platform: ${t.platform} targets: api ui: WebApp port: 3005 ${t.design ? `design: ${t.design}` : designClauseFor(t.platform)} }
}
`);

/** Every multipart upload PATH a frontend source posts to, across the three
 *  spellings the targets use: `api.upload("<p>", …)`, the client's
 *  `rawUpload("<p>", …)`, and Dart's `MultipartRequest('POST', apiUri('<p>'))`. */
function uploadPaths(src: string): string[] {
  const out: string[] = [];
  for (const re of [
    /api\.upload\("([^"]+)"/g,
    /rawUpload\("([^"]+)"/g,
    /MultipartRequest\('POST', apiUri\('([^']+)'\)\)/g,
  ]) {
    for (const m of src.matchAll(re)) out.push(m[1]!);
  }
  return out;
}

/** The multipart upload route(s) the node backend mounts, and the form-field
 *  name each reads the file from — read off its own route table: a POST whose
 *  handler opens with `parseBody()`, whatever the path is called. */
function backendUploadRoutes(
  files: ReadonlyMap<string, string>,
): { path: string; field: string }[] {
  const routes: { path: string; field: string }[] = [];
  for (const [p, src] of files) {
    if (!p.startsWith("api/") || !p.endsWith(".ts")) continue;
    for (const m of src.matchAll(
      /app\.post\("([^"]+)", (?:\w+, )*async \(c\) => \{\s*const body = await c\.req\.parseBody\(\);\s*const file = body\["([^"]+)"\]/g,
    )) {
      routes.push({ path: m[1]!, field: m[2]! });
    }
  }
  return routes;
}

function fileOf(files: ReadonlyMap<string, string>, path: string, id: string): string {
  const src = files.get(path);
  expect(
    src,
    `${id}: ${path} not emitted (have: ${[...files.keys()].filter((k) => k.startsWith("web/")).join(", ")})`,
  ).toBeDefined();
  return src!;
}

describe("FileUpload on Vue / Svelte / Angular / Flutter", () => {
  for (const t of TARGETS) {
    describe(t.id, () => {
      it("uploads to the route the BACKEND mounts, and writes the FileRef back", async () => {
        const files = await generateSystemFiles(SRC(t));
        const routes = backendUploadRoutes(files);
        // Vacuity guard: the backend mounts exactly one multipart upload route.
        expect(routes, "node backend upload routes").toHaveLength(1);
        const [{ path: route, field }] = routes;

        const uploader = fileOf(files, t.uploaderFile, t.id);
        // The client helper is where Vue's `uploadFile` and Angular's standalone
        // path post from; the page source only carries `api.uploadFile(file)`.
        const client = t.clientFile ? fileOf(files, t.clientFile, t.id) : "";

        const usesClientHelper = /api\.uploadFile\(file\)/.test(uploader);
        const paths = uploadPaths(usesClientHelper ? `${uploader}\n${client}` : uploader);
        expect(paths.length, `${t.id}: no upload site found`).toBeGreaterThan(0);
        for (const p of paths) {
          // Every client prefixes the api base to the path it is given.
          expect(
            `${API_BASE_PATH}${p}`,
            `${t.id}: uploads somewhere the backend does not mount`,
          ).toBe(route);
        }
        expect(uploader, `${t.id}: the FileRef is not written back`).toMatch(t.uploaderWriteBack);
        // …and the multipart part carries the field name the backend reads.
        const partSrc = usesClientHelper ? client : uploader;
        expect(
          partSrc.includes(`fd.append("${field}", `) ||
            partSrc.includes(`form.append("${field}", `) ||
            partSrc.includes(`MultipartFile.fromBytes('${field}', `),
          `${t.id}: the file part is not named "${field}" (the backend's field)`,
        ).toBe(true);
      });

      if (t.clientFile) {
        it("the multipart client helper leaves content-type to the browser", async () => {
          const client = fileOf(await generateSystemFiles(SRC(t)), t.clientFile!, t.id);
          const body = client.slice(client.indexOf("async function rawUpload("));
          const fn = body.slice(0, body.indexOf("\n}\n"));
          expect(fn, `${t.id}: no rawUpload helper`).toContain("body: form,");
          // A hardcoded content-type drops the multipart boundary → the server
          // cannot split the body.  (The JSON `rawFetch` sets one; this must not.)
          expect(fn.toLowerCase()).not.toContain("content-type");
          expect(client).toMatch(/form\.append\("file", file\)/);
        });
      }
    });
  }
});
