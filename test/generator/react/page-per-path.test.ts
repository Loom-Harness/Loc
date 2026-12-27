import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// Every way the shell mounts a page: the default shell, no frame, an area's
// frame and an area's sub-frame.  Wiring: `page-per-path-ui` boots only the
// default shell, so nothing booted would see one of the others lose its key.

const SRC = `
system S {
  subdomain Core { context Shop has handlers {
    aggregate Item has crud { name: string  derived display: string = name }
  } }
  api ShopApi has routes(of: Core)
  ui Web has pages(of: [ShopApi]), home {
    page Plain(code: string) { route: "/plain/:code"  body: Text { code } }
    page Fixed { route: "/fixed"  body: Text { "fixed" } }
    page Outlet(code: string) { route: "/outlet/:code"  body: Text { code } }
    area Kiosk {
      frame: none
      page Screen(code: string) { route: "/kiosk/:code"  body: Text { code } }
    }
    area Desk {
      frame: Frame { banner: { start: Text { "Desk" } } }
      page Drawer(code: string) { route: "/desk/:code"  body: Text { code } }
      area Inner {
        subframe: Subframe { top: Text { "Inner" } }
        page Folder(code: string) { route: "/desk/inner/:code"  body: Text { code } }
      }
    }
  }
  storage db { type: postgres }
  resource shopState { for: Shop, kind: state, use: db }
  deployable api { platform: node, contexts: [Shop], dataSources: [shopState], serves: ShopApi, port: 3000 }
  deployable web { platform: web, targets: api, ui: Web { ShopApi: api }, port: 3001, design: shadcn }
}
language Domain { term Item { plural: Items } }
`;

describe("a page is mounted once per path", () => {
  it("wraps exactly the pages whose path takes a parameter, however they are framed", async () => {
    const app = (await generateSystemFiles(SRC)).get("web/src/App.tsx")!;
    const routed = [...app.matchAll(/<Route path="([^"]+)" element=\{<(\w+) \/>\} \/>/g)].map(
      ([, path, page]) => ({ path: path!, page: page! }),
    );
    const lazy = new Map(
      [...app.matchAll(/^const (\w+) = (pagePerPath\()?React\.lazy\(/gm)].map((m) => [
        m[1]!,
        m[2] !== undefined,
      ]),
    );
    const pages = routed.filter((r) => lazy.has(r.page));
    expect(
      pages
        .filter((r) => r.path.includes("/:"))
        .map((r) => r.path)
        .sort(),
    ).toEqual([
      "/desk/:code",
      "/desk/inner/:code",
      "/items/:id",
      "/kiosk/:code",
      "/outlet/:code",
      "/plain/:code",
    ]);
    for (const r of pages) expect(lazy.get(r.page), r.path).toBe(r.path.includes("/:"));
  });
});
