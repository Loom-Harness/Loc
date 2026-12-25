// The `frame` family of the diagnostic-message catalog: frames and sub-frames,
// navigation links, and the removed layout and menu spellings.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below (`../messages.ts`).

import { type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["frame", "link", "sub", "menu", "layout"] as const;

export const messages = {
  "loom.link-unknown-page": (p: { link: unknown; ui: unknown }) =>
    `\`${p.link}(…)\` names no page of ui '${p.ui}'.  A link spells the page's path from the ui: ` +
    `\`Board()\` for a page declared in the ui, \`Admin.Users()\` for a page in \`area Admin\`.`,
  "loom.link-position": (p: { link: unknown }) =>
    `\`${p.link}(…)\` is a page link, and a page link goes only where a link target does: ` +
    `the \`to:\` of an \`Anchor\` or \`Button\`, the page of a \`NavLink\`, or the first argument of \`navigate(…)\`.`,
  "loom.link-no-route": (p: { link: unknown }) =>
    `\`${p.link}(…)\` links to a page with no \`route:\`, so there is no address to go to.  ` +
    `Give the page a \`route:\`.`,
  "loom.link-params-undeclared": (p: {
    link: unknown;
    page: unknown;
    route: unknown;
    placeholders: unknown;
  }) =>
    `\`${p.link}(…)\` links to page '${p.page}', whose route '${p.route}' has the placeholders ` +
    `${p.placeholders} but which declares no parameters, so the link cannot be checked.  ` +
    `Declare them on the page — \`page ${p.page}(id: Customer id) { … }\` — and pass them in the link.`,
  "loom.link-args": (p: { link: unknown; expected: unknown; count: unknown }) =>
    `\`${p.link}(…)\` must pass the page's ${p.count} declared parameter(s), in order and ` +
    `unnamed: (${p.expected}).`,
  "loom.link-arg-type": (p: {
    branch?: unknown;
    link: unknown;
    param: unknown;
    actual: unknown;
    declared: unknown;
  }) =>
    `\`${p.link}(…)\` passes ${p.actual} for parameter '${p.param}', which the page declares as ${p.declared}.${misfitBranch(p.branch)}`,
  "loom.link-path-string": (p: { path: unknown; link?: unknown }) =>
    `\`to: "${p.path}"\` is a path, which goes nowhere once the page moves.  ` +
    (p.link
      ? `Name the page: \`to: ${p.link}\`.`
      : "Name the page it opens (`to: Orders.List()`, `to: Orders.Detail(o.id)`), or write an absolute URL or an in-page `#anchor`."),
  "loom.link-navlink-target": () =>
    "`NavLink` takes one page link: `NavLink { Settings.Profile() }`, with an optional `label:`.",
  "loom.link-navlink-params": (p: { page: unknown }) =>
    `\`NavLink\` links to page '${p.page}', which takes parameters, and a menu link has no value to pass.  ` +
    "Link to a page without parameters, or use an `Anchor` where the value is at hand.",
  "loom.link-navlink-label": (p: { page: unknown }) =>
    `\`NavLink\` to page '${p.page}' has no label: the page's title is not constant text.  ` +
    'Give the link a `label: "…"`, or the page a constant `title:`.',
  "loom.frame-duplicate": (p: { scope: unknown; clause?: unknown }) =>
    p.clause === "subframe"
      ? `${p.scope} declares more than one \`subframe:\`.  An area has one sub-frame; a sub-frame in a nested area stacks inside it.`
      : `${p.scope} declares more than one \`frame:\`.  A scope has one frame; an area's \`frame:\` replaces the inherited one.`,
  "loom.frame-local-state": (p: { component: unknown; region: unknown }) =>
    `The frame's \`${p.region}\` region renders component '${p.component}', which holds local \`state\`. ` +
    "A frame stays mounted across navigation, so that state would outlive every page; keep it in a `store`.",
  "loom.frame-value": () =>
    'A `frame:` is `Frame { banner: …, nav: …, … }`, `extern from "<path>"` for a hand-written frame, or `none` to render the pages below it without a frame.',
  "loom.frame-misplaced": (p: { primitive?: unknown }) =>
    p.primitive === "Subframe"
      ? "`Subframe` is the value of a `subframe:` clause on an area, and appears nowhere else: " +
        "the sub-frame outlives navigation inside its area, so a page or component cannot render one."
      : "`Frame` is the value of a `frame:` clause on a ui or an area, and appears nowhere else: " +
        "the frame outlives navigation, so a page or component cannot render one.",
  "loom.frame-subframe-ui": (p: { ui: unknown }) =>
    `ui '${p.ui}' declares a \`subframe:\`, which belongs to an area: the ui's own wrapper is its \`frame:\`.`,
  "loom.frame-subframe-value": () =>
    "A `subframe:` is `Subframe { side: …, top: …, loading: … }`; there is no `subframe: none`, " +
    "since an area's `frame:` already replaces everything inherited.",
  "loom.frame-subframe-with-frame": (p: { area: unknown }) =>
    `area '${p.area}' declares both \`frame:\` and \`subframe:\`.  An area has one shell clause: ` +
    "a `frame:` replaces the inherited frame, a `subframe:` adds to it.",
  "loom.frame-subframe-region": (p: { region: unknown }) =>
    `\`Subframe\` has no \`${p.region}:\` region: an area adds no route prefix, so no unknown address belongs to it, ` +
    "and the crash panel around the routed page is always generated.  Its regions are `side`, `top` and `loading`.",
  "loom.frame-banner-field": (p: { field: unknown }) =>
    p.field === ""
      ? "`banner:` is `{ start: …, center: …, end: … }`, each region optional."
      : `\`banner:\` has no region '${p.field}'; its regions are \`start\`, \`center\` and \`end\`.`,
  "loom.frame-not-found-area": (p: { area: unknown }) =>
    `The frame of area '${p.area}' declares \`notFound:\`, but an area adds no route prefix, so no unknown address ` +
    "belongs to it.  Put `notFound:` on the ui's frame.",
  "loom.sub-primitive-misplaced": (p: { where: unknown; name: unknown; parents: unknown }) =>
    `\`${p.name}\` is a sub-element of ${p.parents} and has no renderer of its ` +
    `own — its parent consumes it inline.  Spelled anywhere else it degrades to a comment on ` +
    `every frontend (\`{/* ${p.name}: not supported … */}\` on React/Vue/Svelte/Angular/Feliz/` +
    `Flutter, \`<%!-- ${p.name}: … --%>\` on Phoenix LiveView), so the element and everything ` +
    `nested inside it silently disappear from the page.  Make it a direct child of ${p.parents}.`,
} satisfies Record<string, MessageEntry>;
