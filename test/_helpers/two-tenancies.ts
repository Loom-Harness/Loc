import { bindUiApis } from "./bind-ui-apis.js"; // A system with two tenancies, and the systems that declare only one of them.
//
// `twoTenancies(["Clinic", "Lab"])` is the whole system: a `Clinic` tenancy with
// a membership, a `Lab` tenancy with none, and `Reference`, a subdomain of no
// tenancy whose context both listen to.  `twoTenancies(["Lab"])` is the same text
// without the Clinic parts, so the project of `labs` must come out equal in both
// (`test/system/several-tenancies.test.ts`).

export type Tenancy = "Clinic" | "Lab";

/** The declarations of each tenancy, and the lines it adds to the system. */
const PARTS: Readonly<
  Record<Tenancy, { subdomain: string; wiring: string; deployables: string; terms: string }>
> = {
  Clinic: {
    subdomain: `
  subdomain Clinics {
    permissions { membersManage  visitsWrite  clinicsFound }
    sensitivity { pii }
    tenancy using Clinic {
      membership using Doctor(manage: membersManage, founderRole: owner)
    }
    context ClinicDirectory has handlers {
      aggregate Clinic has crud { name: string }
      policy { write Clinic requires currentUser.permissions.contains(permissions.clinicsFound) }
    }
    context ClinicPeople has handlers, multitenancy(Clinic) {
      aggregate Doctor { }
    }
    context Visits has handlers, multitenancy(Clinic) {
      aggregate Visit has crud {
        patient: string
        country: Geo.Country id unchecked
        operation finish() { emit VisitFinished { visit: this.id } }
      }
      event VisitFinished { visit: Visit id }
      // A tenant fold: a row per clinic and visit.
      projection VisitCounts keyed by visit {
        visit: Visit id
        count: int
        on(e: VisitFinished) { count := count + 1 }
      }
      // A fold over a shared event: one row, read by every clinic.
      projection VisitCountries keyed by country {
        country: Geo.Country id
        times: int
        on(e: Geo.CountryRenamed) { times := times + 1 }
      }
    }
  }`,
    wiring: `
  api ClinicApi has routes(of: Clinics)
  resource clinicDirectoryState { for: ClinicDirectory, kind: state, use: pg }
  resource clinicPeopleState { for: ClinicPeople, kind: state, use: pg }
  resource visitsState { for: Visits, kind: state, use: pg }`,
    deployables: `
  deployable clinics {
    platform: node
    contexts: [ClinicDirectory, ClinicPeople, Visits]
    dataSources: [clinicDirectoryState, clinicPeopleState, visitsState]
    channels: [geoBus]
    serves: ClinicApi
    port: 4000
    auth: required
    tenant: user.clinicId
  }`,
    terms: `
  term Clinic { plural: Clinics }
  term Doctor { plural: Doctors }
  term Visit { plural: Visits }
  term VisitCounts { plural: VisitCountses }
  term VisitCountries { plural: VisitCountrieses }`,
  },
  Lab: {
    subdomain: `
  subdomain Labs {
    permissions { labsFound }
    tenancy using Lab
    context LabDirectory has handlers {
      aggregate Lab has crud { name: string }
      policy { write Lab requires currentUser.permissions.contains(permissions.labsFound) }
    }
    context Samples has handlers, multitenancy(Lab) {
      aggregate Sample has crud {
        code: string
        country: Geo.Country id unchecked
      }
      projection SampleCountries keyed by country {
        country: Geo.Country id
        times: int
        on(e: Geo.CountryRenamed) { times := times + 1 }
      }
    }
  }`,
    wiring: `
  api LabApi has routes(of: Labs)
  resource labDirectoryState { for: LabDirectory, kind: state, use: pg }
  resource samplesState { for: Samples, kind: state, use: pg }`,
    deployables: `
  deployable labs {
    platform: node
    contexts: [LabDirectory, Samples]
    dataSources: [labDirectoryState, samplesState]
    channels: [geoBus]
    serves: LabApi
    port: 4001
    auth: required
    tenant: user.labId
  }`,
    terms: `
  term Lab { plural: Labs }
  term Sample { plural: Samples }
  term SampleCountries { plural: SampleCountrieses }`,
  },
};

/** The system with the tenancies `names`, in the order Clinic, Lab.  `durable`
 *  keeps the shared event on a log, so `Geo` has an outbox and dead letters.
 *  `web` gives each tenancy a scaffolded React app of its own, and carries the
 *  country as a string: a page can't pick a `Country` its backend doesn't host. */
export function twoTenancies(
  names: readonly Tenancy[],
  { durable = false, web = false }: { durable?: boolean; web?: boolean } = {},
): string {
  const parts = (["Clinic", "Lab"] as const).filter((n) => names.includes(n)).map((n) => PARTS[n]);
  const webOf = (n: Tenancy): string => {
    const [api, backend, port] =
      n === "Clinic" ? ["ClinicApi", "clinics", 5000] : ["LabApi", "labs", 5001];
    return `
  ui ${n}Ui has pages(of: [${api}]), home { framework: react }
  deployable ${backend}Web { platform: web  targets: ${backend}  ui: ${n}Ui  design: shadcn  auth: ui  port: ${port} }`;
  };
  const webs = web ? names.map(webOf).join("") : "";
  const all = (key: "subdomain" | "wiring" | "deployables" | "terms"): string =>
    parts.map((p) => p[key]).join("");
  // A dead letter is tenant data where there is a tenancy.  Under a single one every context is that tenancy's, so `Geo`'s dead
  // letters have a tenant and its deployable says how a request names one.
  const tenant =
    durable && names.length === 1
      ? `\n    tenant: user.${names[0] === "Clinic" ? "clinicId" : "labId"}`
      : "";
  const claims = names
    .map((n) => (n === "Clinic" ? "  clinicId: Clinic id" : "  labId: Lab id"))
    .join("");
  const src = bindUiApis(`
system Health {
  user { id: string  email: string  emailVerified: bool  permissions: string[]${claims} }
  auth { provider: keycloak  enforcement: opt }
  roles { owner }
${all("subdomain")}
  // No tenancy: every clinic and every lab reads the same countries.
  subdomain Reference {
    permissions { countriesWrite }
    context Geo has handlers {
      aggregate Country has crud {
        code: string
        operation rename(to: string) {
          code := to
          emit CountryRenamed { country: this.id }
        }
      }
      published event CountryRenamed { country: Country id }
      channel CountryNews { carries: [CountryRenamed], delivery: broadcast, retention: ${durable ? "log" : "ephemeral"} }
      policy { write Country requires currentUser.permissions.contains(permissions.countriesWrite) }
    }
  }
  storage pg { type: postgres }
  storage bus { type: ${durable ? "kafka" : "redis"} }
  channelSource geoBus { for: CountryNews, use: bus }${all("wiring")}
  api GeoApi has routes(of: Reference)
  resource geoState { for: Geo, kind: state, use: pg }${all("deployables")}
  deployable reference {
    platform: node
    contexts: [Geo]
    dataSources: [geoState]
    channels: [geoBus]
    serves: GeoApi
    port: 4002
    auth: required${tenant}
  }${webs}
}
language Health {${all("terms")}
  term Country { plural: Countries }
}
`);
  return web ? src.replaceAll("country: Geo.Country id unchecked", "country: string") : src;
}
