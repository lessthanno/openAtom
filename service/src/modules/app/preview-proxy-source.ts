export const PREVIEW_PROXY_PATH = "/home/user/.atoms/preview-proxy.mjs";
export const PREVIEW_LOG_PATH = "/tmp/preview-dev.log";

// Only the editor owns credentials. No request body or API response crosses the frame.
export const PREVIEW_WRITE_BRIDGE = String.raw`(() => {
  if (window.parent === window) return;
  const parentOrigin = location.ancestorOrigins?.[0] || "*";
  function isWrite(method, url) {
    if (!/^(POST|PUT|PATCH|DELETE)$/i.test(method)) return false;
    try {
      const target = new URL(url, document.baseURI);
      return target.origin === location.origin && /^\/api(?:\/|$)/.test(target.pathname);
    } catch { return false; }
  }
  function notify() {
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID();
      function finish() {
        clearTimeout(timer);
        window.removeEventListener("message", receive);
        resolve();
      }
      function receive(event) {
        if (event.source !== window.parent || (parentOrigin !== "*" && event.origin !== parentOrigin)) return;
        if (event.data?.type === "oa:preview-ack" && event.data.requestId === requestId) finish();
      }
      const timer = setTimeout(finish, 35000);
      window.addEventListener("message", receive);
      window.parent.postMessage({ type: "oa:preview-write", requestId }, parentOrigin);
    }).catch(() => {});
  }

  const fetchOriginal = window.fetch.bind(window);
  window.fetch = async function(input, init) {
    const write = isWrite(init?.method ?? input?.method, input?.url ?? input);
    const response = await fetchOriginal(input, init);
    if (write && response.ok) await notify();
    return response;
  };

  const xhr = XMLHttpRequest.prototype;
  const open = xhr.open;
  const send = xhr.send;
  const writes = new WeakSet();
  xhr.open = function(method, url) {
    const result = open.apply(this, arguments);
    if (isWrite(method, url)) writes.add(this);
    else writes.delete(this);
    return result;
  };
  xhr.send = function() {
    if (writes.has(this)) {
      this.addEventListener("loadend", () => {
        if (this.status >= 200 && this.status < 300) void notify();
      }, { once: true });
    }
    return send.apply(this, arguments);
  };
})();`;

// A replacement VM has a new origin. Resolve the anonymous record owner
// before the Vite entry reads localStorage or issues its first API request.
const trustedEditors = (process.env.API_CORS_ORIGINS ?? "").split(",").map(s => s.trim())
  .filter(s => /^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?$/.test(s));
const previewEntry = String.raw`async function restoreIdentity() {
  if (window.parent === window || !window.name.startsWith("oa-preview-")) return;
  const editor = location.ancestorOrigins?.[0] || (document.referrer && new URL(document.referrer).origin);
  if (!${JSON.stringify(trustedEditors)}.includes(editor)) return;
  const nonce = crypto.randomUUID();
  const fields = ["playerId", "vue-task-user-id"];
  const prior = {};
  for (const field of fields) {
    const value = localStorage.getItem(field);
    if (value && /^[a-zA-Z0-9_-]{16,80}$/.test(value)) prior[field] = value;
  }
  await new Promise((resolve, reject) => {
    function send() {
      parent.postMessage({type:"oa:identity-request", nonce, prior, scope:window.name}, editor);
    }
    const interval = setInterval(send, 250);
    const timer = setTimeout(() => finish(false), 7000);
    function finish(ok) {
      clearInterval(interval);
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      if (ok) resolve(); else reject(new Error("Preview identity unavailable"));
    }
    function receive(event) {
      if (event.source !== window.parent || event.origin !== editor ||
          event.data?.type !== "oa:identity-result" || event.data.nonce !== nonce) return;
      try {
        for (const field of fields) {
          const value = event.data.stored?.[field];
          if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(value)) return finish(false);
          if (prior[field] && prior[field] !== value) return finish(false);
        }
        for (const field of fields) if (!prior[field]) localStorage.setItem(field, event.data.stored[field]);
        finish(true);
      } catch { finish(false); }
    }
    window.addEventListener("message", receive);
    send();
  });
}
try {
  await restoreIdentity();
} catch (error) {
  const message = document.createElement("p");
  message.textContent = "Cannot load your preview identity. Check site storage and reopen Preview.";
  document.body.replaceChildren(message);
  throw error;
}
`;

export const PREVIEW_PROXY_SOURCE = String.raw`import http from "node:http";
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

export function stripCrossOriginAttributes(html) {
  return html.replace(/\s+crossorigin=(?:""|'')/gi, "");
}

function spawnChild(command, args, extraEnv = {}) {
  return spawn(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
}

const backend = spawnChild(process.execPath, [tsxBin, "watch", "--clear-screen=false", "--import", "/home/user/.atoms/data-runtime.mjs", "backend/src/index.ts"], {
  ATOMS_API_PORT: String(apiPort),
  NODE_ENV: "development",
});
const frontend = spawnChild(
  process.execPath,
  [viteBin, "--config", "frontend/vite.config.ts", "--host", hostname, "--port", String(vitePort), "--strictPort"],
  {
    ATOMS_VITE_PORT: String(vitePort),
    ATOMS_API_PORT: String(apiPort),
  }
);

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

function forwardPreviewRequest(request, response, attempt = 0) {
  if (response.destroyed || response.writableEnded) return;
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
        "accept-encoding": "identity",
      },
    },
    (upstreamResponse) => {
      const contentType = String(upstreamResponse.headers["content-type"] || "");
      if (!contentType.toLowerCase().includes("text/html")) {
        response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
        return;
      }

      const chunks = [];
      upstreamResponse.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      upstreamResponse.on("end", () => {
        const html = stripCrossOriginAttributes(Buffer.concat(chunks).toString("utf8"));
        const bridge = ${JSON.stringify("<script>" + PREVIEW_WRITE_BRIDGE + "</script>")};
        const body = upstreamPort === vitePort && upstreamResponse.statusCode === 200
          ? html.replace(/<script\s+type=["']module["']\s+src=["'](\/src\/main\.(?:tsx|ts|js))(?:\?t=\d+)?["']\s*>\s*<\/script>/,
              (tag, entry) => request.headers["sec-fetch-dest"] === "iframe"
                ? ${JSON.stringify('<script type="module">' + previewEntry)} + 'await import(' + JSON.stringify(entry) + ');</script>' : tag)
            .replace(/<head\b[^>]*>/i, (head) => head + bridge)
          : html;
        const headers = { ...upstreamResponse.headers };
        delete headers["content-encoding"];
        delete headers["transfer-encoding"];
        headers["content-length"] = String(Buffer.byteLength(body));
        response.writeHead(upstreamResponse.statusCode || 502, headers);
        response.end(body);
      });
    }
  );
  upstream.on("error", (error) => {
    // tsx watch briefly closes the API port on edits. Only replay a bodyless
    // read that never connected. Application responses are always forwarded.
    const read = request.method === "GET" || request.method === "HEAD";
    if (upstreamPort === apiPort && read && error.code === "ECONNREFUSED" && attempt < 6 &&
        !request.headers["transfer-encoding"] && !Number(request.headers["content-length"] || 0) &&
        !response.headersSent && !response.destroyed && !response.writableEnded) {
      setTimeout(() => forwardPreviewRequest(request, response, attempt + 1), 500);
      return;
    }
    if (!response.headersSent) response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    response.end("Preview is starting. Please retry shortly.");
  });
  if (attempt) upstream.end();
  else request.pipe(upstream);
}

const server = http.createServer(forwardPreviewRequest);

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
`;

export function stripEmptyCrossOriginAttributes(html: string): string {
  return html.replace(/\s+crossorigin=(?:""|'')/gi, "");
}

export type PreviewScriptAsset = {
  url: string;
  sendsOrigin: boolean;
};

export function extractPreviewScriptAssets(html: string, previewUrl: string): PreviewScriptAsset[] {
  const assets: PreviewScriptAsset[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attributes = match[1] ?? "";
    const src = attributes
      .match(/\bsrc=(?:"([^"]+)"|'([^']+)')/i)
      ?.slice(1)
      .find(Boolean);
    if (!src) continue;
    const url = new URL(src, previewUrl).toString();
    if (seen.has(url)) continue;
    seen.add(url);
    assets.push({
      url,
      sendsOrigin: /\bcrossorigin=(?:""|'')/i.test(attributes),
    });
  }
  return assets;
}
