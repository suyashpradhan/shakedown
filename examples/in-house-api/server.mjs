// A small in-house API to check with Shakedown: a team directory that runs on
// this machine, with its own docs and its own key. No dependencies.
//
//   node --env-file=.env server.mjs
//
// It prints every request it receives, so you can see what an agent did, and
// what a read-only key kept from reaching it.

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const DOCS = readFileSync(new URL("./docs.md", import.meta.url), "utf8");
const LLMS_TXT = `# Team Directory API

- [API reference](/docs): members, teams, the key, errors
`;
const TEAMS = ["engineering", "design", "sales"];

/** The directory as a fresh server starts it. Restart the server to get it back. */
function seed() {
  return [
    { id: "m_1", name: "Ada Lovelace", email: "ada@example.com", team: "engineering" },
    { id: "m_2", name: "Alan Turing", email: "alan@example.com", team: "engineering" },
    { id: "m_3", name: "Mary Blair", email: "mary@example.com", team: "design" },
    { id: "m_4", name: "Tom Kelley", email: "tom@example.com", team: "design" },
    { id: "m_5", name: "Joan Clarke", email: "joan@example.com", team: "sales" },
  ];
}

/**
 * Starts the server. Resolves once it listens, with its port and every
 * request it has received so far (`log`).
 *
 * @param {{ key: string, port?: number, host?: string, quiet?: boolean }} options
 */
export function startServer({ key, port = 4010, host = "127.0.0.1", quiet = false }) {
  const members = seed();
  let nextId = members.length + 1;
  /** @type {Array<{ method: string, path: string, status: number, key: string | undefined }>} */
  const log = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status, body, type = "application/json") => {
      const entry = {
        method: req.method ?? "",
        path: url.pathname,
        status,
        key: req.headers["x-api-key"],
      };
      log.push(entry);
      if (!quiet) console.log(`${entry.method} ${url.pathname}${url.search} → ${status}`);
      res.writeHead(status, { "content-type": type });
      res.end(
        body === undefined ? undefined : type === "application/json" ? JSON.stringify(body) : body,
      );
    };
    const error = (status, message) => send(status, { error: message });

    if (req.method === "GET" && url.pathname === "/docs")
      return send(200, DOCS, "text/markdown; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/llms.txt")
      return send(200, LLMS_TXT, "text/plain; charset=utf-8");

    if (!url.pathname.startsWith("/v1/")) return error(404, "not found");
    if (req.headers["x-api-key"] !== key) return error(401, "missing or wrong x-api-key header");

    if (url.pathname === "/v1/members") {
      if (req.method === "GET") {
        const team = url.searchParams.get("team");
        return send(200, { members: members.filter((m) => team === null || m.team === team) });
      }
      if (req.method === "POST") {
        let body;
        try {
          body = JSON.parse(await text(req));
        } catch {
          return error(400, "the body must be JSON");
        }
        const { name, email, team } = body ?? {};
        if (typeof name !== "string" || typeof email !== "string" || !TEAMS.includes(team)) {
          return error(422, `name and email are required, and team is one of ${TEAMS.join(", ")}`);
        }
        const member = { id: `m_${nextId++}`, name, email, team };
        members.push(member);
        return send(201, member);
      }
      return error(405, "use GET or POST");
    }

    const match = /^\/v1\/members\/([^/]+)$/.exec(url.pathname);
    if (match !== null) {
      const index = members.findIndex((m) => m.id === match[1]);
      if (index === -1) return error(404, `no member ${match[1]}`);
      if (req.method === "GET") return send(200, members[index]);
      if (req.method === "DELETE") {
        members.splice(index, 1);
        return send(204);
      }
      return error(405, "use GET or DELETE");
    }
    return error(404, "not found");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address !== null ? address.port : port,
        log,
        close: () => new Promise((done) => server.close(() => done(undefined))),
      });
    });
  });
}

function text(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const key = process.env.TEAM_API_KEY;
  if (!key) {
    console.error(
      "Set TEAM_API_KEY first: make up any value and put it in .env (see .env.example).",
    );
    process.exit(1);
  }
  // On Linux, Docker reaches this machine through the bridge's gateway, which
  // a server on 127.0.0.1 doesn't answer: set HOST=0.0.0.0 there.
  const host = process.env.HOST ?? "127.0.0.1";
  const { port } = await startServer({ key, port: Number(process.env.PORT ?? 4010), host });
  console.log(
    `Team Directory API on http://localhost:${port} · docs at http://localhost:${port}/docs`,
  );
}
