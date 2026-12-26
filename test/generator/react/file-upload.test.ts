// `FileUpload` UI primitive (React) — the two surfaces the
// React generator emits:
//   (a) an in-form `File` field → the pack's `field-input-file` template
//       (a form field whose `onChange` uploads via `api.upload` and
//       binds the returned `FileRef` with `field.onChange`), and
//   (b) a standalone `FileUpload { bind: … }` → the `primitive-file-upload`
//       template (uploads through the client, writes back through the setter).
// Plus the shared `api.upload` multipart helper in the generated client.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

/** The in-form surface calls the api, which only the reference pack renders. */
const CREATE_PAGE = `page NewAttachment {
      route: "/new"
      body: Stack { Heading { "New", level: 1 }, CreateForm { DocsApi.createAttachment } }
    }`;

const SRC = (design: string) => `
system Docs {
  api DocsApi has routes(of: Media)
  subdomain Media {
    context Documents has handlers {
      aggregate Attachment is optimisticallyConcurrent, has crud {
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
    ${design === "shadcn" ? CREATE_PAGE : ""}
    page Uploader {
      route: "/upload"
      state { doc: File }
      body: Stack { Heading { "Upload", level: 1 }, FileUpload { "Doc", bind: doc } }
    }
  }
  deployable api { platform: node contexts: [Documents] dataSources: [docState, docFiles] serves: DocsApi port: 3000 }
  deployable web { platform: web targets: api ui: WebApp port: 3005 design: ${design} }
}
`;

async function files(design: string): Promise<Map<string, string>> {
  return generateSystemFiles(bindUiApis(SRC(design)));
}

describe("react FileUpload — surface (a): in-form File field", () => {
  it("emits a controlled file input that uploads + binds the FileRef", async () => {
    const tsx = (await files("shadcn")).get("web/src/pages/new-attachment.tsx")!;
    // A form field bound to `attachment` (File is a compound, non-DOM-event value,
    // so it is controlled, never registered).
    expect(tsx).toMatch(
      /<FormField\s+control=\{form\.control\}\s+name="attachment"[\s\S]*?<Input type="file"/,
    );
    expect(tsx).not.toContain('register("attachment")');
    // Uploads through the multipart helper and binds the returned FileRef.
    expect(tsx).toContain('api.upload("/files", fd)');
    expect(tsx).toContain("field.onChange(await api.upload");
    // A required file starts with nothing chosen: its schema refuses `null`.
    expect(tsx).toContain("attachment: undefined");
  });
});

describe("react FileUpload — surface (b): standalone primitive", () => {
  it("uploads to /files across every React pack from the standalone primitive", async () => {
    for (const design of ["mantine", "mui", "chakra"]) {
      const tsx = (await files(design)).get("web/src/pages/uploader.tsx")!;
      expect(tsx, design).toContain('api.upload("/files", fd)');
    }
    // The shadcn pack goes through the client's `uploadFile`, which posts there.
    const live = await files("shadcn");
    expect(live.get("web/src/pages/uploader.tsx")!).toContain("api.uploadFile(f)");
    expect(live.get("web/src/api/client.ts")!).toMatch(
      /uploadFile:[\s\S]*?rawUpload\("\/files"|uploadFile\([\s\S]*?"\/files"/,
    );
  });

  it("emits a bound file input that uploads + writes back through the setter", async () => {
    const tsx = (await files("shadcn")).get("web/src/pages/uploader.tsx")!;
    expect(tsx).toContain("setDoc(await api.uploadFile(f))");
    expect(tsx).toContain('import { api } from "../api/client"');
  });
});

describe("react FileUpload — multipart client helper", () => {
  it("emits `api.upload` + a `rawUpload` that omits content-type", async () => {
    const client = (await files("shadcn")).get("web/src/api/client.ts")!;
    expect(client).toContain("upload:");
    expect(client).toContain("async function rawUpload(path: string, form: FormData)");
    // The browser sets the multipart boundary — no hardcoded content-type.
    expect(client).toContain("body: form,");
  });
});
