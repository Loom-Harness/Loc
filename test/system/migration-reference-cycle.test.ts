// Two aggregates that refer to each other: no order of `CREATE TABLE`s lets both
// foreign keys be inline, so the one that points forward is added once every
// table exists.

import { describe, expect, it } from "vitest";
import { generateEvolvedSystemFiles, generateSystemFiles } from "../_helpers/generate.js";

const model = (aggregates: string) => `
system Desk {
  subdomain D {
    context Notes has handlers {
      ${aggregates}
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Notes, kind: state, use: pg }
  deployable desk { platform: node contexts: [Notes] dataSources: [st] serves: A port: 3000 }
}
language L { term Folder { plural: Folders } term Page { plural: Pages } term Author { plural: Authors } }
`;
const AUTHOR = "aggregate Author has crud { name: string }";
// The reference list's join table and the outsider wait on the cycle.
const CYCLE = `
  aggregate Folder has crud { title: string  cover: Page id?  pinned: Page id[]  parent: Folder id? }
  aggregate Page has crud { folder: Folder id  author: Author id }`;

/** Every foreign key of the SQL as `table -> target`, in order; throws on one
 *  whose target no earlier statement created. */
function foreignKeys(sql: string): string[] {
  const created = new Set<string>();
  const out: string[] = [];
  for (const stmt of sql.split(";")) {
    const table = /(?:CREATE|ALTER) TABLE "\w+"\."(\w+)"/.exec(stmt)?.[1];
    if (!table) continue;
    if (/CREATE TABLE/.test(stmt)) created.add(table);
    for (const [, target] of stmt.matchAll(/REFERENCES "\w+"\."(\w+)"/g)) {
      if (!created.has(target!)) throw new Error(`${table} references ${target} before it exists`);
      out.push(`${table} -> ${target}`);
    }
  }
  return out;
}

const sqlOf = (files: Map<string, string>) =>
  [...files.keys()]
    .filter((p) => p.startsWith("desk/migrations/") && p.endsWith(".sql"))
    .sort()
    .map((p) => files.get(p)!)
    .join("\n;\n");

const EXPECTED = [
  "folder_pinned -> folders",
  "folder_pinned -> pages",
  "folders -> folders",
  "folders -> pages",
  "pages -> authors",
  "pages -> folders",
];

describe("migrations of aggregates that refer to each other", () => {
  it("keeps every foreign key and creates each target first", async () => {
    const sql = sqlOf(await generateSystemFiles(model(`${AUTHOR}${CYCLE}`)));
    expect(foreignKeys(sql).sort()).toEqual(EXPECTED);
  });

  it("does the same when a later generation adds the cycle, with no destructive flag", async () => {
    const v1 = model(AUTHOR);
    const v2 = model(`${AUTHOR}${CYCLE}`);
    const sql = sqlOf(await generateEvolvedSystemFiles([v1, v2], { allowDestructive: false }));
    expect(foreignKeys(sql).sort()).toEqual(EXPECTED);
  });
});
