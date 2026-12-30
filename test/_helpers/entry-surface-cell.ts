// One cell of the entry-surface census (`test/system/entry-surface-census.test.ts`):
// generate the source, read what each backend and gateway in it mounts and
// starts, and compare that with `entrySurface`.  Every disagreement is
// reported with the key a waiver names it by; the census judges the waivers.
// Runs on a census worker thread, so its input and output are plain data.

import { type EntryKind, entrySurface, httpEntries } from "../../src/ir/plan/entry-surface.js";
import { inMatchOrder } from "../../src/ir/plan/route-order.js";
import { routeSlot } from "../../src/ir/util/api-surface.js";
import {
  contextForEmission,
  namedView,
  systemForEmission,
} from "../../src/system/deployable-view.js";
import { kName } from "../../src/system/kubernetes.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import {
  generateGatewayFiles,
  generateGatewayFilesAndLoom,
  generateSystemFilesAndLoom,
} from "./generate.js";
import {
  deployableFiles,
  gatewayRoutes,
  type MountedBackend,
  mountedRoutes,
  startedEntries,
} from "./mounted-entries.js";
import { systemsOf } from "./system-view.js";

const BACKENDS: readonly MountedBackend[] = ["node", "dotnet", "java", "python", "elixir"];
const isBackend = (p: string): p is MountedBackend => (BACKENDS as readonly string[]).includes(p);

/** Where a gateway runs: its compose project, and its in-cluster workload. */
type GatewayPlace = "gateway" | "gateway-cluster";

/** Framework documentation pages, per backend (they render the OpenAPI
 *  document and read nothing else). */
const DOC_PAGES: Record<MountedBackend, readonly string[]> = {
  node: [],
  dotnet: ["swagger-ui"],
  java: ["swagger-ui"],
  python: ["docs", "redoc"],
  elixir: [],
};

export interface Cell {
  readonly ddd: string;
  readonly source: string;
  /** A corpus template instantiated on one backend (`ddd` carries it). */
  readonly templated: boolean;
  /** The model has a gateway, which version 1 refuses. */
  readonly gateway?: boolean;
}

export interface Finding {
  readonly where: string;
  readonly backend: MountedBackend | GatewayPlace;
  readonly slot: string;
  readonly kind?: EntryKind;
  readonly file?: string;
  /** `<.ddd> [<backend>] <unlisted|unmounted> <slot>`. */
  readonly waiver: string;
}

export interface CellResult {
  readonly unlisted: Finding[];
  readonly unmounted: Finding[];
  readonly badDocPages: string[];
  /** Node routes mounted ahead of a closer one, which is then never reached. */
  readonly swallowed: string[];
  readonly deployables: number;
  readonly kindsSeen: Map<MountedBackend, Set<EntryKind>>;
  /** Gateway deployables compared, and the entry kinds reached on them. */
  readonly gateways: number;
  readonly gatewayKindsSeen: Set<EntryKind>;
  /** Why the source did not generate, for a cell that was skipped. */
  readonly skipped?: string;
}

const waiverKey =
  (ddd: string) =>
  (what: "unlisted" | "unmounted", slot: string): string =>
    `${ddd} ${what} ${slot}`;

export async function censusCell(cell: Cell): Promise<CellResult> {
  const unlisted: Finding[] = [];
  const unmounted: Finding[] = [];
  const badDocPages: string[] = [];
  const swallowed: string[] = [];
  const kindsSeen = new Map<MountedBackend, Set<EntryKind>>();
  const gatewayKindsSeen = new Set<EntryKind>();
  let deployables = 0;
  let gateways = 0;
  const result = () => ({
    unlisted,
    unmounted,
    badDocPages,
    swallowed,
    deployables,
    kindsSeen,
    gateways,
    gatewayKindsSeen,
  });
  let generated: Awaited<ReturnType<typeof generateSystemFilesAndLoom>>;
  try {
    generated = await (cell.gateway ? generateGatewayFilesAndLoom : generateSystemFilesAndLoom)(
      cell.source,
    );
  } catch (e) {
    // Not generatable standalone — `ddd-source-census.test.ts` owns that.
    return { ...result(), skipped: String(e).slice(0, 300) };
  }
  const { files, loom } = generated;
  // A gateway's in-cluster workload is in the k8s output only, generated
  // on demand for the sources that declare a gateway.
  let k8s: Map<string, string> | undefined;
  for (const sys of systemsOf(loom)) {
    for (const d of sys.deployables) {
      if (d.gathers !== undefined) {
        k8s ??= await generateGatewayFiles(cell.source, { emitKubernetes: true });
        gateways++;
        const where = `${cell.ddd} → ${d.name}`;
        const ddd = cell.templated ? cell.ddd : `${cell.ddd} [gateway]`;
        const key = waiverKey(ddd);
        const plan = httpEntries(entrySurface({ deployable: d, contexts: [], sys }));
        const planned = new Map(
          plan.map((e) => [routeSlot(e.trigger.method, e.trigger.path), e.kind]),
        );
        const mounted = gatewayRoutes(
          deployableFiles(files, serviceSlug(d.name)),
          k8s.get(`k8s/${kName(d.name)}-gateway.yaml`),
        );
        const places: [GatewayPlace, typeof mounted.compose][] = [["gateway", mounted.compose]];
        if (mounted.cluster) places.push(["gateway-cluster", mounted.cluster]);
        for (const [place, routes] of places) {
          const slots = new Map(routes.map((r) => [routeSlot(r.method, r.path), r.file]));
          for (const [slot, file] of slots) {
            if (planned.has(slot)) continue;
            unlisted.push({ where, backend: place, slot, file, waiver: key("unlisted", slot) });
          }
          for (const [slot, kind] of planned) {
            if (slots.has(slot)) gatewayKindsSeen.add(kind);
            else
              unmounted.push({
                where,
                backend: place,
                slot,
                kind,
                waiver: key("unmounted", slot),
              });
          }
        }
        continue;
      }
      if (!isBackend(d.platform)) continue;
      const own = deployableFiles(files, serviceSlug(d.name));
      if (own.size === 0) continue;
      deployables++;
      const backend = d.platform;
      const where = `${cell.ddd} → ${d.name}`;
      // The model as this deployable emits it: a frozen backend's view, and the
      // names it gives two declarations of one name.
      const view = namedView(sys, d);
      const hosted = view.subdomains
        .flatMap((m) => m.contexts)
        .filter((c) => d.contextNames.includes(c.name))
        .map((c) => contextForEmission(c, d, sys.apis));
      const plan = entrySurface({
        deployable: d,
        contexts: hosted,
        sys: systemForEmission(view, d),
      });
      const http = httpEntries(plan);
      const planned = new Map(
        http
          .filter((e) => !e.trigger.subtree)
          .map((e) => [routeSlot(e.trigger.method, e.trigger.path), e.kind]),
      );
      const subtrees = http.filter((e) => e.trigger.subtree);
      const mounted = mountedRoutes(backend, own);
      const mountedSlots = new Map(
        mounted.routes.filter((r) => !r.host).map((r) => [routeSlot(r.method, r.path), r.file]),
      );
      const seen = kindsSeen.get(backend) ?? new Set<EntryKind>();
      kindsSeen.set(backend, seen);
      const key = waiverKey(cell.templated ? cell.ddd : `${cell.ddd} [${backend}]`);
      if (backend === "node") {
        const own = mounted.routes.filter((r) => !r.host);
        const right = inMatchOrder(own, (r) => r);
        const at = own.findIndex((r, i) => r !== right[i]);
        if (at >= 0) swallowed.push(`${where}: ${own[at]!.path} ahead of ${right[at]!.path}`);
      }
      for (const [slot, file] of mountedSlots) {
        if (planned.has(slot)) continue;
        unlisted.push({ where, backend, slot, file, waiver: key("unlisted", slot) });
      }
      // A route serving the bound ui is covered by the plan's subtree
      // entry for it, and by nothing else.
      for (const r of mounted.routes.filter((r) => r.host)) {
        const slot = routeSlot(r.method, r.path);
        const under = subtrees.find(
          (e) => e.trigger.method === r.method && r.path.startsWith(e.trigger.path),
        );
        if (under) seen.add(under.kind);
        else
          unlisted.push({
            where,
            backend,
            slot,
            file: r.file,
            waiver: key("unlisted", slot),
          });
      }
      for (const [slot, kind] of planned) {
        if (mountedSlots.has(slot)) {
          seen.add(kind);
          continue;
        }
        unmounted.push({ where, backend, slot, kind, waiver: key("unmounted", slot) });
      }
      // Non-HTTP: the workers each backend starts and the events its
      // dispatchers handle, against the plan's internal entries.
      const started = startedEntries(backend, own);
      const internal = plan.entries.filter((e) => e.role === "internal");
      const plannedWorkers = new Set(
        internal.filter((e) => e.trigger.via !== "event").map((e) => e.kind),
      );
      const plannedEvents = new Set(
        internal.flatMap((e) => (e.trigger.via === "event" ? [e.trigger.event] : [])),
      );
      for (const k of started.workers) {
        if (plannedWorkers.has(k)) seen.add(k);
        else {
          const slot = `start ${k}`;
          unlisted.push({ where, backend, slot, waiver: key("unlisted", slot) });
        }
      }
      for (const k of plannedWorkers) {
        if (!started.workers.has(k as never)) {
          const slot = `start ${k}`;
          unmounted.push({ where, backend, slot, kind: k, waiver: key("unmounted", slot) });
        }
      }
      for (const ev of started.events) {
        if (plannedEvents.has(ev)) continue;
        const slot = `on ${ev}`;
        unlisted.push({ where, backend, slot, waiver: key("unlisted", slot) });
      }
      for (const e of internal) {
        if (e.trigger.via !== "event") continue;
        if (started.events.has(e.trigger.event)) {
          seen.add(e.kind);
          continue;
        }
        const slot = `on ${e.trigger.event}`;
        unmounted.push({
          where,
          backend,
          slot,
          kind: e.kind,
          waiver: key("unmounted", slot),
        });
      }
      for (const page of mounted.docPages) {
        if (!DOC_PAGES[backend].includes(page)) badDocPages.push(`${where}: ${page}`);
      }
    }
  }
  return result();
}
