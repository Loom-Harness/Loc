// The `roles` family of the diagnostic-message catalog: the permission
// catalogue, the system's role catalogue and the bare role / permission names
// that refer to them.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["role", "roles", "permission", "service"] as const;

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
  "loom.service-gate-unsatisfiable": (p: {
    entry: unknown;
    principal: unknown;
    role: unknown;
    gate: unknown;
  }) =>
    `'${p.entry}' runs a block as '${p.principal}', and a gate in it can never admit that one: ` +
    `\`${p.gate}\`.  '${p.principal}' holds the role '${p.role}' and that role's grants, and no other claim, ` +
    `so every run would answer 403.  Admit '${p.role}' in the gate, grant the role the permission it asks for, ` +
    `or run the block as a principal whose role passes it.`,
  "loom.service-gate-unsatisfiable#reference": (p: {
    entry: unknown;
    principal: unknown;
    role: unknown;
    field: unknown;
    target: unknown;
    gate: unknown;
  }) =>
    `'${p.entry}' saves '${p.field}' in a block that runs as '${p.principal}'. The save checks that the ` +
    `'${p.target}' it names exists by reading it, and that read is gated by \`requires ${p.gate}\`, which can ` +
    `never admit '${p.principal}': it holds the role '${p.role}' and that role's grants, and no other claim. So ` +
    `every run would be refused as a reference to a missing row, though the row exists.  Admit '${p.role}' in ` +
    `the read gate, run the block as a principal whose role passes it, or store the id as given: declare ` +
    `'${p.field}' \`unchecked\`.`,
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
