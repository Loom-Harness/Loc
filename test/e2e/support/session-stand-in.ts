import { type ChildProcess, spawn } from "node:child_process";

// A stand-in for the backend behind a previewed SPA whose deployable says
// `auth: ui`: with no answer to the session probe the app draws its sign-in screen
// for every route, and a browser suite sees nothing else.

const SERVER = `
const http = require("node:http");
const user = { id: "00000000-0000-4000-8000-0000000000aa", role: "admin", permissions: [] };
http.createServer((req, res) => {
  const signedIn = req.url.split("?")[0] === "/api/auth/me";
  res.writeHead(signedIn ? 200 : 500, { "content-type": signedIn ? "application/json" : "text/plain" });
  res.end(signedIn ? JSON.stringify(user) : "");
}).listen(Number(process.argv[1]), "127.0.0.1");
`;

export interface SessionStandIn {
  /** What the preview server needs to reach it. */
  env: { VITE_API_PROXY_TARGET: string };
  stop(): void;
}

/** Answer `/api/auth/me` with a signed-in admin and every other call as the
 *  preview server does with no backend behind it.
 *  Its own process: a suite that runs Playwright with `execSync` blocks this one. */
export function startSessionStandIn(port: number): SessionStandIn {
  const server: ChildProcess = spawn(process.execPath, ["-e", SERVER, String(port)], {
    stdio: "ignore",
  });
  return {
    env: { VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}` },
    stop: () => void server.kill(),
  };
}
