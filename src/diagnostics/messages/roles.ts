// The `roles` family of the diagnostic-message catalog: the permission
// catalogue, the system's role catalogue and the bare role / permission names
// that refer to them.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["role", "roles", "permission"] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/permissions.ts
  // ----------------------------------------------------------------------
  "loom.permission-implies-self": (p: { name: unknown }) =>
    `permission '${p.name}' cannot 'implies' itself.`,
  "loom.permission-implies-unknown": (p: { name: unknown; target: unknown; subName: unknown }) =>
    `permission '${p.name}' implies '${p.target}', which is not a permission declared ` +
    `in subdomain '${p.subName}'. Declare it in a 'permissions { … }' block, or fix the name.`,

  "loom.roles-duplicate-block": (p: { sysName: unknown }) =>
    `System '${p.sysName}' declares its roles in more than one 'roles { … }' block. Keep one block per system and move the roles into it.`,
  "loom.role-duplicate": (p: { name: unknown }) =>
    `Role '${p.name}' is declared twice in the 'roles { … }' catalogue.`,
  "loom.role-grant-unknown": (p: { role: unknown; grant: unknown }) =>
    `Role '${p.role}' grants '${p.grant}', which no subdomain's 'permissions { … }' catalogue declares. Declare the permission, or fix the name.`,
  "loom.role-grant-ambiguous": (p: { role: unknown; grant: unknown }) =>
    `Role '${p.role}' grants '${p.grant}', which more than one subdomain declares. Qualify it: 'Sub.permissions.${p.grant}'.`,
  "loom.role-unknown": (p: { name: unknown; known: unknown }) =>
    `'${p.name}' is not a role of this system. ${p.known}`,
  "loom.role-service-principal#duplicate": (p: { name: unknown }) =>
    `Service principal 'user ${p.name}' is declared twice.`,
  "loom.role-service-principal#setting": (p: { name: unknown; key: unknown }) =>
    `'user ${p.name} { ${p.key}: … }': a service principal takes only \`role: <catalogue role>\`.`,
  "loom.role-service-principal#role": (p: { name: unknown }) =>
    `'user ${p.name}' names exactly one catalogue role: \`user ${p.name} { role: <role> }\`.  ` +
    "It acts in every tenant with that role's grants.",
  "loom.permission-unknown": (p: { name: unknown; known: unknown }) =>
    `'${p.name}' is not a permission declared here. ${p.known}`,
} as const satisfies Record<string, MessageEntry>;
