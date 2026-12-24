import http from "node:http";
import net from "node:net";
import process from "node:process";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const publicPort = Number(process.env.ATOMS_PREVIEW_PORT || 3000);
const vitePort = Number(process.env.ATOMS_VITE_PORT || 3001);
const apiPort = Number(process.env.ATOMS_API_PORT || 3002);
const hostname = "0.0.0.0";
const requireFromApp = createRequire(process.cwd() + "/package.json");
const viteBin = path.join(path.dirname(requireFromApp.resolve("vite/package.json")), "bin", "vite.js");
const tsxBin = requireFromApp.resolve("tsx/cli");

function spawnChild(command, args, extraEnv = {}) {
  return spawn(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
}

const backend = spawnChild(process.execPath, [tsxBin, "watch", "--clear-screen=false", "backend/src/index.ts"], {
  ATOMS_API_PORT: String(apiPort),
  NODE_ENV: "development",
});
const frontend = spawnChild(process.execPath, [viteBin, "--config", "frontend/vite.config.ts", "--host", hostname, "--port", String(vitePort), "--strictPort"], {
  ATOMS_VITE_PORT: String(vitePort),
  ATOMS_API_PORT: String(apiPort),
});

const children = [backend, frontend];
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill(signal);
  setTimeout(() => process.exit(0), 1_000).unref();
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
for (const child of children) {
  child.on("exit", (code, signal) => {
    if (!stopping) {
      console.error("[atoms preview] child exited", { code, signal });
      stop("SIGTERM");
      process.exit(code ?? 1);
    }
  });
}

function upstreamPortFor(url) {
  return String(url || "").startsWith("/api") ? apiPort : vitePort;
}

const server = http.createServer((request, response) => {
  const upstreamPort = upstreamPortFor(request.url);
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: upstreamPort,
      method: request.method,
      path: request.url,
      headers: {
        ...request.headers,
        host: "localhost:" + upstreamPort,
      },
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    }
  );
  upstream.on("error", (error) => {
    if (!response.headersSent) response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    response.end("Preview is starting. Please retry shortly.\n" + error.message);
  });
  request.pipe(upstream);
});

server.on("upgrade", (request, socket, head) => {
  const upstreamPort = upstreamPortFor(request.url);
  const upstream = net.connect(upstreamPort, "127.0.0.1", () => {
    const lines = [request.method + " " + request.url + " HTTP/1.1"];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i];
      const lowerName = name.toLowerCase();
      let value = request.rawHeaders[i + 1];
      if (lowerName === "host") value = "localhost:" + upstreamPort;
      lines.push(name + ": " + value);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

function listenWhenReady() {
  const viteProbe = net.connect(vitePort, "127.0.0.1");
  viteProbe.once("connect", () => {
    viteProbe.destroy();
    const apiProbe = net.connect(apiPort, "127.0.0.1");
    apiProbe.once("connect", () => {
      apiProbe.destroy();
      server.listen(publicPort, hostname, () => {
        console.log("[atoms preview] proxy ready on " + publicPort + " -> vite " + vitePort + " / api " + apiPort);
      });
    });
    apiProbe.once("error", () => setTimeout(listenWhenReady, 250));
  });
  viteProbe.once("error", () => setTimeout(listenWhenReady, 250));
}
listenWhenReady();
