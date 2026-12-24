// The role catalogue and the names that refer to it.
//
//   - loom.roles-duplicate-block — a system declares one `roles { }` block.
//   - loom.role-duplicate — a role is declared once.
//   - loom.role-grant-unknown / loom.role-grant-ambiguous — a `grants [ … ]`
//     entry names exactly one permission of a subdomain catalogue.
//   - loom.role-unknown / loom.permission-unknown — a bare name where a role
//     (`currentUser.role == clerk`) or a permission
//     (`currentUser.permissions.contains(ordersRead)`) belongs resolves to the
//     catalogue; a name no catalogue (and no local binding) holds is refused.
//   - loom.removed-string-role / loom.removed-string-permission — the string
//     spelling of either (`currentUser.role == "clerk"`).

import type { AstNode, ValidationAcceptor } from "langium";
import { AstUtils } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  barePermission,
  grantedPermission,
  permissionOperands,
  roleNamed,
  roleOperands,
  subdomainPermissionDecls,
  systemRoles,
} from "../catalogue.js";
import { projectSystemMembers } from "../composed-roots.js";
import type { DddServices } from "../ddd-module.js";
import {
  isBinaryChain,
  isNameRef,
  isPostfixChain,
  isRolesBlock,
  isServicePrincipal,
  isStringLit,
  isSubdomain,
  isSystem,
  type Model,
  type System,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";
import { buildNameUniverse } from "./names.js";

const CATALOGUE_DECLS: ReadonlySet<string> = new Set(["RoleDecl", "PermissionDecl"]);

export function checkRoles(model: Model, accept: ValidationAcceptor, services?: DddServices): void {
  for (const node of modelContents(model)) {
    if (isSystem(node)) {
      checkCatalogue(node, accept);
      checkServicePrincipals(node, accept);
    }
  }
  let bound: Set<string> | undefined;
  const isBoundElsewhere = (name: string): boolean => {
    bound ??= buildNameUniverse(model, services, CATALOGUE_DECLS);
    return bound.has(name);
  };
  for (const node of modelContents(model)) {
    if (!isBinaryChain(node) && !isPostfixChain(node)) continue;
    for (const operand of roleOperands(node)) {
      if (isStringLit(operand)) {
        accept("error", diagMessage("loom.removed-string-role", { name: operand.value }), {
          node: operand,
          code: "loom.removed-string-role",
        });
      } else if (isNameRef(operand) && !roleNamed(operand, operand.name)) {
        if (!isBoundElsewhere(operand.name) && hasRoleScope(operand)) {
          const roles = systemRoles(AstUtils.getContainerOfType(operand, isSystem));
          accept(
            "error",
            diagMessage("loom.role-unknown", {
              name: operand.name,
              known:
                roles.length === 0
                  ? "Declare it in a `roles { … }` block of the system."
                  : `The system declares: ${roles.map((r) => r.name).join(", ")}.`,
            }),
            { node: operand, property: "name", code: "loom.role-unknown" },
          );
        }
      }
    }
    for (const operand of permissionOperands(node)) {
      if (isStringLit(operand)) {
        accept(
          "error",
          diagMessage("loom.removed-string-permission", {
            name: operand.value.slice(operand.value.lastIndexOf(".") + 1),
          }),
          {
            node: operand,
            code: "loom.removed-string-permission",
          },
        );
      } else if (isNameRef(operand) && !barePermission(operand, operand.name)) {
        if (!isBoundElsewhere(operand.name) && hasRoleScope(operand)) {
          accept(
            "error",
            diagMessage("loom.permission-unknown", {
              name: operand.name,
              known: `Declare it in the enclosing subdomain's \`permissions { … }\` block, or write \`Sub.permissions.${operand.name}\` from another subdomain.`,
            }),
            { node: operand, property: "name", code: "loom.permission-unknown" },
          );
        }
      }
    }
  }
}

/** A name is checked only inside a system: a stray document has no catalogue. */
function hasRoleScope(node: AstNode): boolean {
  return AstUtils.getContainerOfType(node, isSystem) !== undefined;
}

function checkCatalogue(sys: System, accept: ValidationAcceptor): void {
  const blocks = sys.members.filter(isRolesBlock);
  blocks.slice(1).forEach((b) => {
    accept("error", diagMessage("loom.roles-duplicate-block", { sysName: sys.name }), {
      node: b,
      keyword: "roles",
      code: "loom.roles-duplicate-block",
    });
  });
  const seen = new Set<string>();
  for (const b of blocks) {
    for (const d of b.decls) {
      if (seen.has(d.name)) {
        accept("error", diagMessage("loom.role-duplicate", { name: d.name }), {
          node: d,
          property: "name",
          code: "loom.role-duplicate",
        });
      }
      seen.add(d.name);
      d.grants.forEach((grant, i) => {
        if (grantedPermission(sys, grant)) return;
        const bare = !grant.includes(".");
        const ambiguous =
          bare &&
          projectSystemMembers(sys)
            .filter(isSubdomain)
            .filter((s) => subdomainPermissionDecls(s).some((p) => p.name === grant)).length > 1;
        const where = { node: d, property: "grants" as const, index: i };
        if (ambiguous) {
          accept("error", diagMessage("loom.role-grant-ambiguous", { role: d.name, grant }), {
            ...where,
            code: "loom.role-grant-ambiguous",
          });
        } else {
          accept("error", diagMessage("loom.role-grant-unknown", { role: d.name, grant }), {
            ...where,
            code: "loom.role-grant-unknown",
          });
        }
      });
    }
  }
}

/** `user Janitor { role: janitor }`: each service principal names one
 *  catalogue role and nothing else, and no two share a name. */
function checkServicePrincipals(sys: System, accept: ValidationAcceptor): void {
  const roles = new Set(systemRoles(sys).map((r) => r.name));
  const seen = new Set<string>();
  for (const sp of sys.members.filter(isServicePrincipal)) {
    if (seen.has(sp.name)) {
      accept("error", diagMessage("loom.role-service-principal#duplicate", { name: sp.name }), {
        node: sp,
        property: "name",
        code: "loom.role-service-principal",
      });
    }
    seen.add(sp.name);
    for (const st of sp.settings) {
      if (st.key !== "role") {
        accept(
          "error",
          diagMessage("loom.role-service-principal#setting", { name: sp.name, key: st.key }),
          { node: st, property: "key", code: "loom.role-service-principal" },
        );
      } else if (!roles.has(st.value)) {
        accept(
          "error",
          diagMessage("loom.role-unknown", {
            name: st.value,
            known:
              roles.size === 0
                ? "Declare it in a `roles { … }` block of the system."
                : `The system declares: ${[...roles].join(", ")}.`,
          }),
          { node: st, property: "value", code: "loom.role-unknown" },
        );
      }
    }
    if (sp.settings.filter((st) => st.key === "role").length !== 1) {
      accept("error", diagMessage("loom.role-service-principal#role", { name: sp.name }), {
        node: sp,
        property: "name",
        code: "loom.role-service-principal",
      });
    }
  }
}
