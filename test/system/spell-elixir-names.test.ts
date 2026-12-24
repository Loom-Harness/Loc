// The words a generated Phoenix project uses for the names its emitters invent
// (`src/generator/_symbols/elixir-names.ts`), and the clash checks behind them.
// String tier on purpose: a private name has no wire effect, so no booted tier
// observes its spelling.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spellElixirNames } from "../../src/generator/_symbols/elixir-names.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function spelledFiles(files: Record<string, string>, types: string[] = []): Map<string, string> {
  const all = new Map(Object.entries(files));
  const changed = spellElixirNames(all, { types: new Set(types), columnTypes: "Shop" });
  return new Map([...all].map(([p, src]) => [p, changed.get(p) ?? src]));
}

const FILE = "lib/shop/shop.ex";
const spelled = (src: string, types: string[] = []): string =>
  spelledFiles({ [FILE]: src }, types).get(FILE)!;

describe("a private helper", () => {
  it("takes its word at the definition, the calls, the captures and the plugs", () => {
    expect(
      spelled(
        "plug :__cast_path_id\n# see __cast_path_id/2\ndefp __cast_path_id(c, _), do: c\ndef f(c), do: Enum.map(c, &__cast_path_id/2) |> __cast_path_id([])\n",
      ),
    ).toBe(
      "plug :validate_path_id\n# see validate_path_id/2\ndefp validate_path_id(c, _), do: c\ndef f(c), do: Enum.map(c, &validate_path_id/2) |> validate_path_id([])\n",
    );
  });

  it("keeps the reserved spelling beside a function of that name", () => {
    const src = "def id_param(x), do: x\ndefp __id_param(x), do: x\ndef f(x), do: __id_param(x)\n";
    expect(spelled(src)).toBe(src);
  });

  it("keeps the reserved spelling where an import has the word", () => {
    const src = "defp __put_change(x), do: x\n";
    expect(spelled(src)).toBe(src);
  });

  it("leaves a map key and Ecto's reflection names", () => {
    const src =
      'defp __expected_version(c), do: c\ndef __filters__(x), do: Map.get(x, "__expected_version")\n';
    expect(spelled(src)).toBe(
      'defp expected_version(c), do: c\ndef __filters__(x), do: Map.get(x, "__expected_version")\n',
    );
  });
});

describe("a public helper", () => {
  const caller = "def run(o), do: Shop.__save_order(o)\n";
  it("is renamed with its callers", () => {
    const out = spelledFiles({ [FILE]: "def __save_order(o), do: o\n", "lib/shop/run.ex": caller });
    expect(out.get(FILE)).toBe("def save_order(o), do: o\n");
    expect(out.get("lib/shop/run.ex")).toBe("def run(o), do: Shop.save_order(o)\n");
  });

  it("keeps the reserved spelling everywhere when one definer has the word", () => {
    const files = {
      [FILE]: "def __save_order(o), do: o\n",
      "lib/shop/other.ex": "def save_order(o, p), do: {o, p}\ndef __save_order(o), do: o\n",
      "lib/shop/run.ex": caller,
    };
    expect(Object.fromEntries(spelledFiles(files))).toEqual(files);
  });
});

describe("a local", () => {
  it("takes its word, numbered past a name the function has", () => {
    expect(spelled("def f(event) do\n  __event_0 = event\n  g(__event_0)\nend\n")).toBe(
      "def f(event) do\n  event2 = event\n  g(event2)\nend\n",
    );
    expect(spelled("def f(x) do\n  __event_0 = x\n  __event_0\nend\n")).toBe(
      "def f(x) do\n  event = x\n  event\nend\n",
    );
  });

  it("is respelled inside interpolation and a template, not in text", () => {
    expect(spelled('def f(__left), do: "__left #{__left}"\n')).toBe(
      'def f(left), do: "__left #{left}"\n',
    );
    expect(spelled('def f(__item), do: ~H"<p title={__item}>__item <%= __item %></p>"\n')).toBe(
      'def f(item), do: ~H"<p title={item}>__item <%= item %></p>"\n',
    );
  });
});

describe("the struct a function works on", () => {
  it("is named after its type, in the binding and not in a field or an atom", () => {
    expect(
      spelled("def f(%Shop.Order{} = record), do: {record.record, :record, %{record: record}}\n", [
        "order",
      ]),
    ).toBe("def f(%Shop.Order{} = order), do: {order.record, :record, %{record: order}}\n");
  });

  it("stays `record` where the function has a parameter of that name", () => {
    const src = "def f(%Shop.Order{} = record, order), do: {record, order}\n";
    expect(spelled(src, ["order"])).toBe(src);
  });
});

describe("the column types", () => {
  it("sit under the app, and a user's text stays", () => {
    expect(spelled('field :at, Loom.Datetime\nx = "Loom.Datetime"\ny = App.Loom.Datetime\n')).toBe(
      'field :at, Shop.Datetime\nx = "Loom.Datetime"\ny = App.Loom.Datetime\n',
    );
  });
});

/** Models that between them reach the changeset, controller, handler,
 *  workflow, provenance and LiveView emitters. */
const MODELS: readonly string[] = [
  "web/src/examples/storefront-elixir.ddd",
  "web/src/examples/store-showcase-elixir.ddd",
  "examples/tasks-vanilla.ddd",
];

/** Reserved names the project keeps: a LiveView event or assign, a data key.
 *  Each stands after `:`, `"` or `.`, or before `:`. */
const RESERVED_NAME = /(?<![\w:"'.@/])__[a-z]\w*(?![\w:])/g;

describe("reserved names never reach generated Elixir", () => {
  it("every generated module spells its helpers and locals as words", async () => {
    const offenders: string[] = [];
    let files = 0;
    for (const model of MODELS) {
      const source = readFileSync(path.join(REPO, model), "utf8");
      for (const [file, text] of await generateSystemFiles(source)) {
        if (!/\.exs?$/.test(file)) continue;
        files++;
        for (const m of text.matchAll(RESERVED_NAME))
          if (!m[0].endsWith("__")) offenders.push(`${path.basename(model)} ${file}: ${m[0]}`);
      }
    }
    expectReach("generated Elixir files", files, 150);
    expect([...new Set(offenders)]).toEqual([]);
  });
});
