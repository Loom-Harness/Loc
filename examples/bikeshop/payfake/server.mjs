// A stand-in for the card provider.  The token chooses the answer.
import { createServer } from "node:http";
let n = 0;
createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    if (req.url === "/count") return res.end(JSON.stringify({ charges: n }));
    const { token = "" } = raw ? JSON.parse(raw) : {};
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (token === "declined") return send(402, { reason: "The card was declined." });
    if (token === "lost") return req.socket.destroy();
    if (token === "slow") return setTimeout(() => send(200, { ref: `ch_${++n}` }), 5000);
    if (token === "never") return;
    send(200, { ref: `ch_${++n}` });
  });
}).listen(8090);
