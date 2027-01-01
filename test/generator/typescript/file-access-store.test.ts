// The emitted `host/files.store.ts`, run: who is answered a file, and which
// keys a row may take (docs/target-language.md §8).  The module is transpiled
// as emitted and its imports are answered by small in-memory stand-ins.

import ts from "typescript";
import { beforeEach, describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `system Vault {
  roles { hr }
  user { id: guid  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Work has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.role == hr }

      aggregate Doc is tenantOwned, optimisticallyConcurrent has crud {
        title: string
        body: File
        scan: File? mask unless currentUser.role == hr
      }
    }
  }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  storage uploads { type: localDisk }
  resource state { for: Work, kind: state, use: pg }
  resource files { for: Work, kind: objectStore, use: uploads }
  deployable d {
    platform: node
    contexts: [Work]
    resources: [state, files]
    serves: WorkApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}`;

interface User {
  id: string;
  operatingTenant: string;
  role: string;
  isSystem?: boolean;
  causedBy?: string;
}
interface Ref {
  key: string;
  contentType?: string;
  size?: number;
}
interface Doc {
  id: string;
  body: Ref;
  scan: Ref | null;
  _events?: { type: string; proof?: Ref; note?: Ref }[];
}

const ann: User = { id: "ann", operatingTenant: "acme", role: "hr" };
const bo: User = { id: "bo", operatingTenant: "acme", role: "staff" };
const gus: User = { id: "gus", operatingTenant: "globex", role: "hr" };

let current: User | null = ann;
const objects = new Map<string, string>();
const rows = new Map<string, Doc>();
/** The tenants a row is readable by — its own, plus any it was shared with. */
const readers = new Map<string, string[]>();

/** Stands in for the candidate query (`file-access.mjs` runs the real one): the
 *  ids of rows holding the key. */
const db = {
  execute: async (key: string) => ({
    rows: [...rows.values()]
      .filter((r) => r.body.key === key || r.scan?.key === key)
      .map((r) => ({ id: r.id })),
  }),
};
/** The work of the request: whoever is signed in at each use. */
const work = {
  get caller() {
    return current === null ? { kind: "anonymous" } : { kind: "principal", user: current };
  },
  run: (body: (handle: unknown) => unknown) => body(db),
};
class DocRepository {
  async findById(id: string): Promise<Doc | null> {
    const orgs = readers.get(id) ?? [];
    return orgs.includes(current?.operatingTenant ?? "") ? (rows.get(id) ?? null) : null;
  }
  /** The first line is the one every generated `save` starts with. */
  async save(doc: Doc): Promise<void> {
    await store.admitFiles([["body"], ["scan"]], doc, () => this.findById(doc.id), work, {
      Noted: [["proof"]],
    });
    rows.set(doc.id, doc);
    if (!readers.has(doc.id)) readers.set(doc.id, [current?.operatingTenant ?? ""]);
  }
}
/** The aggregate's serializer: `scan` is masked for all but hr. */
const docWire = (doc: Doc, user: User | null): Doc =>
  user?.role === "hr" ? { ...doc } : { ...doc, scan: null };

interface Store {
  uploadFile(work: unknown, bytes: Uint8Array, contentType: string): Promise<{ key: string }>;
  downloadFile(work: unknown, key: string): Promise<unknown>;
  admitFiles(
    paths: string[][],
    row: unknown,
    stored: () => Promise<unknown>,
    work: unknown,
    sent: Record<string, string[][]>,
  ): Promise<void>;
}

let store: Store;
let repo: DocRepository;

async function load(): Promise<Store> {
  const files = await generateSystemFiles(SOURCE);
  const source = [...files.entries()].find(([p]) => p.endsWith("host/files.store.ts"))?.[1];
  expect(source, "no host/files.store.ts emitted").toBeDefined();
  const js = ts.transpileModule(source!, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const stubs: Record<string, unknown> = {
    "node:crypto": await import("node:crypto"),
    "../platform/resources/localDisk": {
      files$putBytes: async (key: string) => void objects.set(key, "bytes"),
      files$getBytes: async (key: string) =>
        objects.has(key) ? { body: objects.get(key), contentType: "text/plain", size: 5 } : null,
    },
    "drizzle-orm": { sql: (_: unknown, ...values: unknown[]) => String(values[0]) },
    "../work/doc.repository": { DocRepository },
    "../work/doc.wire": { docWire },
    "../platform/auth/callers": {
      stampedBy: () => ({ currentUser: current }),
      userOf: () => current,
    },
    // The rows of this store are never held by a body, so every read is apart.
    "../platform/gate": { readingAside: (on: unknown) => on },
    "../platform/store": { sqlOf: (handle: unknown) => handle },
    "../platform/wire": { release: (object: unknown) => object },
    // Every upload is young here; the time limits are `upload-cleanup.mjs`'s.
    "../platform/uploads.store": {
      recordUpload: async () => undefined,
      uploadExpired: async () => false,
      uploadCopied: async () => undefined,
    },
    "../platform/file-address": {
      fileAddress: ({ key }: { key: string }) => `/api/files/${key}`,
      isFileKey: (key: string) => /^(?:[0-9a-f]{32}~){0,2}[0-9a-f-]{36}$/.test(key),
      savedAddress: ({ key }: { key: string }) => `/api/files/${key}`,
    },
    "../kernel/errors": { DomainError: class extends Error {} },
    "./ids": { DocId: (id: string) => id },
  };
  const module = { exports: {} as Record<string, unknown> };
  const require = (name: string): unknown => {
    if (!(name in stubs)) throw new Error(`unstubbed import ${name}`);
    return stubs[name];
  };
  new Function("require", "module", "exports", js)(require, module, module.exports);
  return module.exports as unknown as Store;
}

const download = (as: User, key: string) => {
  current = as;
  return store.downloadFile(work, key);
};
const upload = async (as: User): Promise<string> => {
  current = as;
  return (await store.uploadFile(work, new Uint8Array([1]), "text/plain")).key;
};
const save = (as: User, id: string, body: string, scan: string | null = null) => {
  current = as;
  return repo.save({ id, body: { key: body }, scan: scan === null ? null : { key: scan } });
};

describe("node file store", () => {
  beforeEach(async () => {
    objects.clear();
    rows.clear();
    readers.clear();
    current = ann;
    store ??= await load();
    repo = new DocRepository();
  });

  it("answers an upload no row holds to its uploader alone", async () => {
    const key = await upload(ann);
    expect(await download(ann, key)).toMatchObject({ body: "bytes" });
    expect(await download(bo, key)).toBeNull();
    expect(await download(gus, key)).toBeNull();
  });

  it("shows no id in the key, and two keys of one uploader share nothing", async () => {
    const [one, two] = [await upload(ann), await upload(ann)];
    expect(one).not.toContain("acme");
    expect(one).not.toContain("ann");
    expect(one.split("~")[0]).not.toBe(two.split("~")[0]);
    expect(one.split("~")[1]).not.toBe(two.split("~")[1]);
  });

  it("reads a held file through the row, whoever uploaded it", async () => {
    const key = await upload(ann);
    await save(ann, "d1", key);
    expect(await download(bo, key)).toMatchObject({ body: "bytes" });
    expect(await download(gus, key)).toBeNull();
    // A row shared with another tenant: the key's tenant digest is not consulted.
    readers.set("d1", ["acme", "globex"]);
    expect(await download(gus, key)).toMatchObject({ body: "bytes" });
  });

  it("answers no file the caller's rows hide, the uploader included", async () => {
    const key = await upload(ann);
    await save(ann, "d1", key);
    readers.set("d1", []);
    expect(await download(ann, key)).toBeNull();
  });

  it("follows the field mask", async () => {
    const [body, scan] = [await upload(ann), await upload(ann)];
    await save(ann, "d1", body, scan);
    expect(await download(ann, scan)).toMatchObject({ body: "bytes" });
    expect(await download(bo, scan)).toBeNull();
  });

  it("takes a new key only of a stored object, from the writer's tenant", async () => {
    const key = await upload(ann);
    await expect(save(gus, "g1", key)).rejects.toThrow("one you may read");
    await expect(
      save(ann, "d1", `${key.slice(0, -1)}${key.endsWith("0") ? "1" : "0"}`),
    ).rejects.toThrow("one you may read");
    await save(ann, "d2", key);
    expect(rows.get("d2")?.body.key).toBe(key);
  });

  it("takes an unheld upload only from its uploader", async () => {
    const key = await upload(ann);
    await expect(save(bo, "b1", key)).rejects.toThrow("one you may read");
  });

  it("takes a held file only from a caller who may read it", async () => {
    const [body, scan, hidden] = [await upload(ann), await upload(ann), await upload(ann)];
    await save(ann, "d1", body, scan);
    await save(ann, "d2", hidden);
    readers.set("d2", []);
    // The same tenant, refused by the field mask and by the row read.
    await expect(save(bo, "b1", scan)).rejects.toThrow("one you may read");
    await expect(save(bo, "b1", hidden)).rejects.toThrow("one you may read");
    await save(bo, "b1", body);
    expect(rows.get("b1")?.body.key).toBe(body);
  });

  it("keeps a key only in the field that held it", async () => {
    const [body, scan] = [await upload(ann), await upload(ann)];
    await save(ann, "d1", body, scan);
    // bo is refused the masked scan; putting its key in the unmasked field
    // must not make it readable.
    await expect(save(bo, "d1", scan, scan)).rejects.toThrow("one you may read");
    await save(bo, "d1", body, scan);
  });

  it("checks a file only an event carries as it checks one a field holds", async () => {
    const [body, mine, theirs] = [await upload(ann), await upload(ann), await upload(gus)];
    const emit = (as: User, key: string, type = "Noted") => {
      current = as;
      const proof: Ref = { key, contentType: "image/png", size: 1 };
      return repo
        .save({ id: "d1", body: { key: body }, scan: null, _events: [{ type, proof }] })
        .then(() => proof);
    };
    await save(ann, "d1", body);
    expect(await emit(ann, mine)).toMatchObject({ key: mine, contentType: "text/plain", size: 5 });
    await expect(emit(ann, theirs)).rejects.toThrow("one you may read");
    await expect(emit(bo, mine)).rejects.toThrow("one you may read");
    await expect(emit(ann, "no-such-key")).rejects.toThrow("one you may read");
  });

  it("lets an operation send on a file its row holds, or held until this save", async () => {
    const [body, scan, next] = [await upload(ann), await upload(ann), await upload(bo)];
    await save(ann, "d1", body, scan);
    // bo is refused the masked scan, but the operation names it, not bo.
    current = bo;
    const events = [
      { type: "Noted", proof: { key: scan } },
      { type: "Noted", proof: { key: next } },
    ];
    await repo.save({ id: "d1", body: { key: next }, scan: null, _events: events });
    expect(rows.get("d1")?.body.key).toBe(next);
  });

  it("keeps a key written before keys named their minter readable and unattachable", async () => {
    const legacy = "0b0c1d2e-0000-4000-8000-000000000001";
    objects.set(legacy, "bytes");
    rows.set("old", { id: "old", body: { key: legacy }, scan: null });
    readers.set("old", ["acme"]);
    expect(await download(bo, legacy)).toMatchObject({ body: "bytes" });
    await save(bo, "old", legacy);
    await expect(save(bo, "new", legacy)).rejects.toThrow("one you may read");
  });

  it("lets a reactor attach what its event's originator uploaded, in that tenant", async () => {
    const key = await upload(ann);
    const system = (operatingTenant: string, causedBy: string): User => ({
      id: "system",
      operatingTenant,
      role: "",
      isSystem: true,
      causedBy,
    });
    await expect(save(system("globex", "ann"), "s1", key)).rejects.toThrow("one you may read");
    await expect(save(system("acme", "bo"), "s2", key)).rejects.toThrow("one you may read");
    await save(system("acme", "ann"), "s3", key);
    expect(rows.get("s3")?.body.key).toBe(key);
    current = null;
    await expect(repo.save({ id: "s4", body: { key }, scan: null })).rejects.toThrow(
      "one you may read",
    );
  });
});

describe("node file store, where a holder is gated or elsewhere", () => {
  const store = async (source: string): Promise<string> => {
    const files = await generateSystemFiles(source);
    return [...files.entries()].find(([p]) => p.endsWith("host/files.store.ts"))?.[1] ?? "";
  };

  // Text assertions: a second database and a signed-in caller refused by
  // default both need a booted deployable no tier here has.
  it("gates a file as the row's own read does under default-deny", async () => {
    const source = SOURCE.replace(
      "policy { write Org requires currentUser.role == hr }",
      "policy { write Org requires currentUser.role == hr\n write Doc requires currentUser.role == hr\n read Org requires false\n read Doc requires false }",
    ).replace("enforcement: opt", "enforcement: denyByDefault");
    // No holder's row is loaded: each is refused as a row that is not there.
    expect(await store(source)).toContain("      return null;\n    },");
    expect(await store(source)).not.toContain(".findById(");
    expect(await store(SOURCE)).toContain(".findById(");
  });

  it("looks for a holder in its own context's database", async () => {
    const two = SOURCE.replace(
      "  api WorkApi",
      "  subdomain Side {\n    context Notes has handlers {\n      aggregate Memo has crud { pic: File }\n    }\n  }\n  api WorkApi",
    )
      .replace("storage uploads", "storage pg2 { type: postgres }\n  storage uploads")
      .replace(
        "  deployable d {",
        "  resource notes { for: Notes, kind: state, use: pg2 }\n  deployable d {",
      )
      .replace("contexts: [Work]", "contexts: [Work, Notes]")
      .replace("resources: [state, files]", "resources: [state, files, notes]");
    expect(await store(two)).toMatch(
      /work\.on\("d_pg2"\)\.run\(async \(db\) => \(\(await sqlOf<\w+>\(db\)\.execute\(/,
    );
  });
});
