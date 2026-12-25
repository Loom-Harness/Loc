// The `gateway` family of the diagnostic-message catalog: the gateway platform's
// `gathers:` and `apps { … }` clauses.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below (`../messages.ts`).

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["gateway"] as const;

export const messages = {
  "loom.gateway-after-v1": (p: { name: unknown }) =>
    `Deployable '${p.name}' is a gateway, which is not part of version 1. Remove it and give each web deployable its own port.`,
  "loom.gateway-after-v1#apps": (_p: Record<string, never>) =>
    "`Apps {}` lists the apps of a gateway, which is not part of version 1. Remove it, or link the other app by its URL.",
  "loom.gateway-gathers-misplaced": (p: { name: unknown; platform: unknown; gateways: unknown }) =>
    `'gathers:' on deployable '${p.name}' (platform '${p.platform}') is only valid on a gateway deployable (${p.gateways}).`,
  "loom.gateway-gathers-missing": (p: { name: unknown }) =>
    `Gateway deployable '${p.name}' gathers nothing.  List the web deployables it serves: 'gathers: [ web at "/" ]'.`,
  "loom.gateway-clause-invalid": (p: { name: unknown; clause: unknown }) =>
    `Gateway deployable '${p.name}' declares '${p.clause}:', but a gateway hosts no context, ui, api or data source of its own; it only serves the web deployables its 'gathers:' lists.  Move '${p.clause}:' to the deployable that owns it.`,
  "loom.gateway-path-invalid#leading-slash": (p: { name: unknown; path: unknown }) =>
    `Gateway '${p.name}' serves a part at '${p.path}', which does not start with '/'.  Write it as '/${p.path}'.`,
  "loom.gateway-path-invalid#trailing-slash": (p: { name: unknown; path: unknown }) =>
    `Gateway '${p.name}' serves a part at '${p.path}', which ends in '/'.  Only the root path '/' ends in a slash; drop the trailing one.`,
  "loom.gateway-path-invalid#segment": (p: { name: unknown; path: unknown; segment: unknown }) =>
    `Gateway '${p.name}' serves a part at '${p.path}', whose segment '${p.segment}' is not a plain path segment.  A segment is letters, digits, '-', '_', '.' or '~', and is neither empty, '.' nor '..'.`,
  "loom.gateway-path-invalid#reserved": (p: { name: unknown; path: unknown; prefix: unknown }) =>
    `Gateway '${p.name}' serves a part at '${p.path}', under '${p.prefix}', which the gateway keeps for itself: '/api' routes to its parts' backend and '/_gateway' is its own probe and apps list.  Pick another path.`,
  "loom.gateway-path-duplicate": (p: {
    name: unknown;
    path: unknown;
    first: unknown;
    second: unknown;
  }) =>
    `Gateway '${p.name}' serves both '${p.first}' and '${p.second}' at '${p.path}'.  Give each part its own path.`,
  "loom.gateway-part-duplicate": (p: { name: unknown; part: unknown }) =>
    `Gateway '${p.name}' lists '${p.part}' more than once in 'gathers:'.  A deployable is served under one path.`,
  "loom.gateway-apps-misplaced": (p: { name: unknown; platform: unknown; gateways: unknown }) =>
    `'apps { … }' on deployable '${p.name}' (platform '${p.platform}') is only valid on a gateway deployable (${p.gateways}): the list of apps belongs to the front door that serves them.`,
  "loom.gateway-app-not-gathered": (p: { name: unknown; part: unknown }) =>
    `Gateway '${p.name}' lists app '${p.part}', which its 'gathers:' does not serve.  Gather it ('${p.part} at "/…"') or drop it from 'apps'.`,
  "loom.gateway-app-duplicate": (p: { name: unknown; part: unknown }) =>
    `Gateway '${p.name}' lists app '${p.part}' more than once in 'apps'.  List each app once.`,
  "loom.gateway-part-not-web": (p: {
    name: unknown;
    part: unknown;
    platform: unknown;
    frontends: unknown;
  }) =>
    `Gateway '${p.name}' gathers '${p.part}' (platform '${p.platform}'), which is not a web frontend.  A gateway serves frontend deployables (${p.frontends}); a backend is reached through the frontends that target it.`,
  "loom.gateway-targets-mixed": (p: { name: unknown; targets: unknown }) =>
    `Gateway '${p.name}' gathers parts that target different backends (${p.targets}).  Every part of a gateway targets the same backend, so one session and one '/api' serve them all.`,
  "loom.gateway-part-shared": (p: { part: unknown; gateways: unknown }) =>
    `Deployable '${p.part}' is gathered by more than one gateway (${p.gateways}).  A web deployable sits behind one front door.`,
} satisfies Record<string, MessageEntry>;
