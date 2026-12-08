// The `date` scalar — a calendar day — at the lowest altitudes that can see
// each of its contracts: the parse (a soft type name; `time` declined with its
// reason), the per-backend representation (column, wire validator, domain type),
// the python import wiring, and the frontend ICU runtime's local-midnight rule.
// The end-to-end round trip (written `2026-01-01` → read `2026-01-01` with every
// process at UTC−5) is the corpus fixture `test/fixtures/corpus/date-scalar.ddd`
// on the behavioral legs.

import { describe, expect, it } from "vitest";
import { renderI18nModule } from "../../src/generator/_frontend/i18n-runtime.js";
import { finalizePyModule, PY_IMPORTS } from "../../src/generator/_imports/python.js";
import { PY_CALENDAR_DATE } from "../../src/generator/python/emit/calendar-date.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string) => `
system Clinic {
  subdomain Care {
    context Clinic {
      aggregate Patient with crudish {
        name: string
        date: date
        derived year: int = date.year()
        derived gap: int = date.daysUntil(date)
      }
      repository Patients for Patient
      criterion Before(cutoff: date) of Patient = this.date < cutoff
      queryHandler ListBefore(cutoff: date): Patient[] {
        let r = Patients.all(Before(cutoff))
        return r
      }
    }
  }
  api ClinicApi from Care
  storage primary { type: postgres }
  resource clinicState { for: Clinic, kind: state, use: primary }
  deployable d { platform: ${platformSource(platform)} contexts: [Clinic] dataSources: [clinicState] serves: ClinicApi port: 4000 }
}
`;

function fileMatching(files: Map<string, string>, re: RegExp): string {
  const hit = [...files].find(([p]) => re.test(p));
  expect(hit, `no emitted file matches ${re}`).toBeDefined();
  return hit![1];
}

describe("date scalar — parse", () => {
  it("`date` is a type AND stays a legal field name", async () => {
    const r = await parseString(system("node"));
    expect(r.errors).toEqual([]);
  });

  it("`time` is declined with its reason, not offered as a near miss", async () => {
    const r = await parseString(`
      system S { subdomain D { context C { aggregate A { opensAt: time } } } }
    `);
    const msg = r.errors.join("\n");
    expect(msg).toContain("Loom has no time-of-day type");
    expect(msg).toContain("'date' for a calendar day");
  });
});

// Full-system generation; generous under a loaded runner.
const GEN_TIMEOUT = 180_000;

describe("date scalar — per-backend representation", () => {
  it(
    "node: a `date` column in string mode, a `.date()` wire validator, a string domain field",
    async () => {
      const files = await generateSystemFiles(system("node"));
      expect(fileMatching(files, /clinic\/schema\.ts$/)).toContain(
        'date: date("date", { mode: "string" }).notNull()',
      );
      expect(fileMatching(files, /patient\.routes\.ts$/)).toContain("date: z.string().date()");
      expect(fileMatching(files, /clinic\/patient\.ts$/)).toContain("private _date: string;");
      expect(fileMatching(files, /_initial\.sql$/)).toContain('"date" DATE NOT NULL');
    },
    GEN_TIMEOUT,
  );

  it(
    "dotnet: DateOnly in the domain, an exact yyyy-MM-dd parse at the command boundary",
    async () => {
      const files = await generateSystemFiles(system("dotnet"));
      expect(fileMatching(files, /Domain\/Patients\/Patient\.cs$/)).toContain(
        "public DateOnly Date",
      );
      const all = [...files.values()].join("\n");
      expect(all).toContain("DateOnly.TryParseExact(");
      expect(all).toContain(
        `ToString("yyyy'-'MM'-'dd", System.Globalization.CultureInfo.InvariantCulture)`,
      );
    },
    GEN_TIMEOUT,
  );

  it(
    "dotnet + dapper: the DateOnly type handler is registered after the data source, with or without a search_path",
    async () => {
      const files = await generateSystemFiles(system("dotnet { persistence: dapper }"));
      const program = fileMatching(files, /(^|\/)Program\.cs$/);
      expect(program).toContain("Dapper.SqlMapper.AddTypeHandler(new ");
      expect(program).toContain("DateOnlyTypeHandler()");
      expect([...files.keys()].some((p) => p.endsWith("DateOnlyTypeHandler.cs"))).toBe(true);
      // Registered after the data source (whichever form it ends in), before use.
      const dataSource = program.indexOf("Npgsql.NpgsqlDataSource.Create(");
      expect(dataSource).toBeGreaterThanOrEqual(0);
      expect(program.indexOf("AddTypeHandler(")).toBeGreaterThan(dataSource);
    },
    GEN_TIMEOUT,
  );

  it(
    "java: LocalDate in the domain, a pointed WireFormatException.date parse",
    async () => {
      const files = await generateSystemFiles(system("java"));
      const all = [...files.values()].join("\n");
      expect(all).toContain("java.time.LocalDate date");
      expect(all).toContain('WireFormatException.date(request.date(), "/date")');
    },
    GEN_TIMEOUT,
  );

  it(
    "python: `datetime.date` under the CalendarDate alias, so a field named `date` cannot shadow it",
    async () => {
      const files = await generateSystemFiles(system("python"));
      const domain = fileMatching(files, /app\/domain\/patient\.py$/);
      expect(domain).toContain("from datetime import date as CalendarDate");
      expect(domain).toContain("date: CalendarDate");
      expect(fileMatching(files, /app\/db\/schema\.py$/)).toContain("mapped_column(Date");
    },
    GEN_TIMEOUT,
  );

  it(
    "elixir: an Ecto `:date` field and a `:date` column",
    async () => {
      const files = await generateSystemFiles(system("elixir"));
      expect(fileMatching(files, /lib\/d\/clinic\/patient\.ex$/)).toContain("field :date, :date");
      expect(fileMatching(files, /create_patients\.exs$/)).toContain("add :date, :date");
    },
    GEN_TIMEOUT,
  );
});

describe("date scalar — python import wiring", () => {
  it("a module that names CalendarDate imports it under the alias; one that does not, does not", () => {
    const withDate = finalizePyModule(
      `"""Doc."""\n\nfrom __future__ import annotations\n\n${PY_IMPORTS}\n\nx: ${PY_CALENDAR_DATE}\n`,
    );
    expect(withDate).toContain("from datetime import date as CalendarDate");
    expect(withDate).toContain("x: CalendarDate");
    expect(withDate.indexOf("from __future__")).toBeLessThan(withDate.indexOf("from datetime"));
    expect(finalizePyModule("x = 1\n")).toBe("x = 1\n");
  });
});

describe("date scalar — the frontend ICU runtime formats a date at LOCAL midnight", () => {
  it("a `{d, date}` hole's YYYY-MM-DD value is that day west of UTC; other holes are untouched", () => {
    const src = renderI18nModule("app");
    const fn = src.slice(
      src.indexOf("function formatValues"),
      src.indexOf("/** Translate a message key"),
    );
    const js = fn
      .replace(/: Values/g, "")
      .replace("(message: string, values)", "(message, values)");
    const formatValues = new Function(`${js}; return formatValues;`)() as (
      m: string,
      v: Record<string, unknown>,
    ) => Record<string, unknown>;
    const prev = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const out = formatValues("Born {d, date, ::yMMMd} — {n}", {
        d: "2026-01-01",
        n: "2026-01-01",
      });
      expect((out.d as Date).getDate()).toBe(1);
      expect((out.d as Date).getMonth()).toBe(0);
      expect(out.n).toBe("2026-01-01");
    } finally {
      process.env.TZ = prev;
    }
  });
});
