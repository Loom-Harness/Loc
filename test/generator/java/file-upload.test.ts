import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Java/Spring backend — File upload/download (M-T1.2 slice 2c).  A `File` field
// stores its `FileRef` ({url,key,contentType,size}) in a jsonb column
// (@JdbcTypeCode) and the deployable serves app-level `POST /files` /
// `GET /files/{key}` over the bound objectStore's raw-bytes adapter.  Slice 1
// shipped the type + wire; only Hono served the endpoints.  This is the Java leg
// — AND it completes File on Java: the FileRef record was never emitted and the
// wire mapper fell through to `Object`, so a File-bearing project didn't compile.
// Statically proven by the `file-upload.ddd` build case (gradle testClasses).
// ---------------------------------------------------------------------------

const SRC = `
system FileSys {
  subdomain Docs {
    context Docs with scaffoldHandlers {
      aggregate Doc {
        title: string
        blob: File
      }
      repository Docs for Doc { }
    }
  }
  api DocsApi with scaffoldApi(of: Docs)

  storage pg   { type: postgres }
  storage disk { type: localDisk }

  resource docState { for: Docs, kind: state,       use: pg }
  resource docFiles { for: Docs, kind: objectStore, use: disk }

  deployable api {
    platform: java
    contexts: [Docs]
    dataSources: [docState, docFiles]
    serves: DocsApi
    port: 8080
  }
}
`;

async function build(src = SRC): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

describe("java File upload (slice 2c)", () => {
  it("types the File DTO component as FileRef (not Object) + imports it", async () => {
    const files = await build();
    let resp = "";
    for (const [p, c] of files) if (p.endsWith("DocResponse.java")) resp = c;
    expect(resp).toContain("import com.loom.api.kernel.FileRef;");
    expect(resp).toContain("FileRef blob");
    expect(resp).not.toContain("Object blob");
  });

  it("a File-free project emits no FileRef record and no FilesController", async () => {
    const plain = SRC.replace("        blob: File\n", "")
      .replace("  storage disk { type: localDisk }\n", "")
      .replace("  resource docFiles { for: Docs, kind: objectStore, use: disk }\n", "")
      .replace("dataSources: [docState, docFiles]", "dataSources: [docState]");
    const files = await build(plain);
    expect([...files.keys()].some((p) => p.endsWith("FileRef.java"))).toBe(false);
    expect([...files.keys()].some((p) => p.endsWith("FilesController.java"))).toBe(false);
  });
});
