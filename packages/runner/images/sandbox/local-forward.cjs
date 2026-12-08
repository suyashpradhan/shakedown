// Makes `localhost:<port>` inside the sandbox mean the user's machine, for the
// ports the config lists (ADR 0071), without giving the sandbox a route out.
//
// Inside a container, localhost is the container. So for each listed port this
// listens on 127.0.0.1 and ::1, and tunnels every connection to the recording
// proxy with `CONNECT localhost:<port>`. The proxy checks the port against the
// run's allowlist, records the traffic like any other, and forwards it to the
// host machine. Tools keep NO_PROXY=localhost: they connect here directly, so
// curl, Node and Python behave alike, whatever they do with proxy variables.
//
// Usage: node local-forward.cjs <port>... Prints `ready` once every port listens.
"use strict";

const net = require("node:net");

const PROXY_HOST = process.env.SHAKEDOWN_PROXY_HOST || "shakedown-proxy";
const PROXY_PORT = Number(process.env.SHAKEDOWN_PROXY_PORT || 8080);
const ports = process.argv.slice(2).map(Number);

if (ports.length === 0 || ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
  console.error(`local-forward: expected ports, got ${process.argv.slice(2).join(" ")}`);
  process.exit(2);
}

function tunnel(client, port) {
  const upstream = net.connect(PROXY_PORT, PROXY_HOST);
  let head = Buffer.alloc(0);
  const early = [];
  const keep = (chunk) => early.push(chunk);
  client.on("data", keep);
  const fail = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on("error", fail);
  upstream.on("error", fail);
  upstream.once("connect", () => {
    upstream.write(`CONNECT localhost:${port} HTTP/1.1\r\nHost: localhost:${port}\r\n\r\n`);
  });
  const onHead = (chunk) => {
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf("\r\n\r\n");
    if (end === -1) return;
    upstream.off("data", onHead);
    const status = head.subarray(0, end).toString("latin1").split(" ")[1];
    if (status !== "200") {
      // The proxy refused (a port the config doesn't list): pass its answer on.
      client.end(head.subarray(0));
      upstream.destroy();
      return;
    }
    client.off("data", keep);
    for (const chunk of early) upstream.write(chunk);
    const rest = head.subarray(end + 4);
    if (rest.length > 0) client.write(rest);
    client.pipe(upstream);
    upstream.pipe(client);
  };
  upstream.on("data", onHead);
}

let listening = 0;
const servers = [];
for (const port of ports) {
  for (const host of ["127.0.0.1", "::1"]) {
    const server = net.createServer((client) => tunnel(client, port));
    server.on("error", (error) => {
      // ::1 is missing where IPv6 is off; 127.0.0.1 is enough then.
      if (host === "::1" && (error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT")) {
        if (++listening === ports.length * 2) console.log("ready");
        return;
      }
      console.error(`local-forward: can't listen on ${host}:${port}: ${error.message}`);
      process.exit(1);
    });
    server.listen(port, host, () => {
      if (++listening === ports.length * 2) console.log("ready");
    });
    servers.push(server);
  }
}
