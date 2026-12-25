// The node kit's session cookie (`kit/node/platform/auth/session-cookie`), run
// as the real source the generated project ships.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  clearSessionCookie,
  fitsSessionCookie,
  sessionToken,
  setSessionCookie,
} from "~/platform/auth/session-cookie";

const OPTIONS = { httpOnly: true, secure: true, sameSite: "Lax", path: "/" } as const;

/** What a browser holds after an answer: each cookie, dropped when too long. */
async function browser(token: string | null, held = new Map<string, string>()) {
  const app = new Hono();
  app.get("/", (c) => {
    if (token === null) clearSessionCookie(c);
    else setSessionCookie(c, token, OPTIONS);
    return c.body(null, 204);
  });
  const cookie = [...held].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await app.request("/", { headers: { cookie } });
  const jar = new Map(held);
  for (const line of res.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split("; ");
    const eq = pair!.indexOf("=");
    if (attrs.includes("Max-Age=0")) jar.delete(pair!.slice(0, eq));
    else if (pair!.length <= 4096) jar.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    if (!attrs.includes("Max-Age=0"))
      expect(attrs).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax"]));
  }
  return { jar, header: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
}
const tokenOf = (n: number): string => `ey.${"0123456789".repeat(n / 10)}`.slice(0, n);

describe("node kit: the session cookie", () => {
  it("a token of any size it accepts comes back whole", async () => {
    for (const n of [10, 4000, 4001, 8000, 11_999, 12_000]) {
      const token = tokenOf(n);
      expect(fitsSessionCookie(token), String(n)).toBe(true);
      expect(sessionToken((await browser(token)).header) === token, String(n)).toBe(true);
    }
    expect(fitsSessionCookie(tokenOf(12_001))).toBe(false);
  });

  it("a shorter token leaves no part of the longer one before it", async () => {
    const long = await browser(tokenOf(9000));
    expect([...long.jar.keys()]).toEqual(["session", "session.1", "session.2"]);
    const short = await browser("short", long.jar);
    expect([...short.jar]).toEqual([["session", "short"]]);
  });

  it("clearing removes every part", async () => {
    const long = await browser(tokenOf(9000));
    expect((await browser(null, long.jar)).jar.size).toBe(0);
  });

  it("no session cookie is no token", () => {
    expect(sessionToken(undefined)).toBeNull();
    expect(sessionToken("other=1; session.1=x")).toBeNull();
    expect(sessionToken("session=")).toBeNull();
  });
});
