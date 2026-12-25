import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { verifyStudioPreviewReadiness, waitForStudioPreviewReadiness } from "@/modules/app/studio-preview-readiness";

function sandboxWith(stdoutByCommand: { port: string; http?: string }) {
  const run = vi.fn(async (command: string) => {
    if (command.includes("/dev/tcp/localhost/3000")) {
      return { exitCode: 0, stdout: stdoutByCommand.port, stderr: "" };
    }
    if (command.includes("__ATOMS_HTTP_STATUS__")) {
      return { exitCode: 0, stdout: stdoutByCommand.http ?? "", stderr: "" };
    }
    if (command.includes("ATOMS_TRANSIENT_SCAFFOLD_V1")) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  return { sandbox: { commands: { run } }, run };
}

describe("verifyStudioPreviewReadiness", () => {
  it("waits only for an untouched API starter when a first page uses a business endpoint", async () => {
    const root = mkdtempSync(join(tmpdir(), "studio-readiness-"));
    try {
      mkdirSync(join(root, "backend/src"), { recursive: true });
      mkdirSync(join(root, "frontend/src"), { recursive: true });
      for (const name of ["routes.ts", "index.ts"]) {
        copyFileSync(join("../platform/e2b-sandbox/webapp-scaffold/backend/src", name), join(root, "backend/src", name));
      }
      const { sandbox, run } = sandboxWith({ port: "OPEN", http: "__ATOMS_HTTP_STATUS__=200\n<html></html>" });
      const check = async (first = true) => {
        await verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true, waitForFirstApi: first });
        const command = run.mock.calls.at(-1)![0].replace("/home/user/app", root);
        return execFileSync("bash", ["-c", command], { encoding: "utf8" }).trim();
      };
      writeFileSync(join(root, "frontend/src/App.tsx"), 'fetch("/api/health")');
      expect(await check()).toBe("");
      writeFileSync(join(root, "frontend/src/list.ts"), 'fetch("/api/items")');
      expect(await check()).toBe("DEFAULT_SCAFFOLD");
      expect(await check(false)).toBe("");
      writeFileSync(join(root, "backend/src/routes.ts"), 'app.get("/api/items", handler)');
      expect(await check()).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects the pre-marker orange template but not a customer page quoting its heading", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=200\n<main><div>Atoms Studio</div><h1>Your blank canvas is ready</h1><span>Workflow tool</span><p>The preview will update here as soon as your app starts taking shape.</p></main>",
    });
    await expect(verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true })).resolves.toMatchObject({ status: "default-scaffold" });
    const customer = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=200\n<main><h1>Your blank canvas is ready</h1><p>A customer drawing app</p></main>",
    });
    await expect(verifyStudioPreviewReadiness(customer.sandbox, { rejectDefaultScaffold: true })).resolves.toMatchObject({ status: "ready" });
  });
  it("does not report ready when the port accepts TCP but Next returns HTTP 503", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=503\nService Unavailable",
    });

    await expect(verifyStudioPreviewReadiness(sandbox)).resolves.toEqual({
      status: "http-error",
      httpStatus: 503,
      rootHtml: "Service Unavailable",
    });
  });

  it("reports a closed Preview port without issuing an HTTP request", async () => {
    const { sandbox, run } = sandboxWith({ port: "CLOSED\n" });

    await expect(verifyStudioPreviewReadiness(sandbox, { portAttempts: 1 })).resolves.toEqual({ status: "port-closed" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("rejects the default scaffold when the runtime is expected to contain a completed build", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: `__ATOMS_HTTP_STATUS__=200\n<html data-atoms-transient-scaffold="v1"><h1>Totally new marketing copy</h1></html>`,
    });

    await expect(verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true })).resolves.toEqual({
      status: "default-scaffold",
      httpStatus: 200,
      rootHtml: `<html data-atoms-transient-scaffold="v1"><h1>Totally new marketing copy</h1></html>`,
    });
  });

  it("does not report ready while the preview proxy is still starting", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=200\nPreview is starting. Please retry shortly.",
    });

    await expect(verifyStudioPreviewReadiness(sandbox)).resolves.toMatchObject({
      status: "starting-preview",
      httpStatus: 200,
    });
  });

  it("reports a healthy rendered page as ready", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=200\n<html><main>Customer dashboard</main></html>",
    });

    await expect(verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true })).resolves.toEqual({
      status: "ready",
      httpStatus: 200,
      rootHtml: "<html><main>Customer dashboard</main></html>",
    });
  });

  it("accepts a same-server redirect response without following an untrusted redirect target", async () => {
    const { sandbox } = sandboxWith({
      port: "OPEN\n",
      http: "__ATOMS_HTTP_STATUS__=307\n",
    });

    await expect(verifyStudioPreviewReadiness(sandbox)).resolves.toEqual({
      status: "ready",
      httpStatus: 307,
      rootHtml: "",
    });
  });
});

describe("waitForStudioPreviewReadiness", () => {
  it("waits for a healthy HTTP response instead of accepting a TCP-only Preview", async () => {
    let httpAttempt = 0;
    const run = vi.fn(async (command: string) => {
      if (command.includes("/dev/tcp/localhost/3000")) return { stdout: "OPEN\n" };
      httpAttempt += 1;
      return {
        stdout: httpAttempt === 1 ? "__ATOMS_HTTP_STATUS__=503\nCompiling" : "__ATOMS_HTTP_STATUS__=200\n<html><main>Ready</main></html>",
      };
    });

    await expect(
      waitForStudioPreviewReadiness(
        { commands: { run } },
        {
          attempts: 2,
          retryDelayMs: 1,
          sleep: vi.fn(async () => {}),
        }
      )
    ).resolves.toMatchObject({ status: "ready", httpStatus: 200 });
    expect(httpAttempt).toBe(2);
  });

  it("treats a transient scaffold as a terminal waiting-first-source state without consuming the retry budget", async () => {
    const { sandbox, run } = sandboxWith({
      port: "OPEN\n",
      http: `__ATOMS_HTTP_STATUS__=200\n<html data-atoms-transient-scaffold="v1"><h1>Preparing</h1></html>`,
    });
    const sleep = vi.fn(async () => {
      throw new Error("scaffold readiness must not retry");
    });

    await expect(
      waitForStudioPreviewReadiness(sandbox, {
        attempts: 60,
        rejectDefaultScaffold: true,
        retryDelayMs: 1,
        sleep,
      })
    ).resolves.toMatchObject({ status: "default-scaffold" });
    expect(run.mock.calls.filter(([command]) => String(command).includes("__ATOMS_HTTP_STATUS__"))).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("returns the final HTTP failure when Preview never becomes healthy", async () => {
    const { sandbox } = sandboxWith({ port: "OPEN\n", http: "__ATOMS_HTTP_STATUS__=503\nCompiling" });

    await expect(
      waitForStudioPreviewReadiness(sandbox, {
        attempts: 2,
        retryDelayMs: 1,
        sleep: vi.fn(async () => {}),
      })
    ).resolves.toEqual({ status: "http-error", httpStatus: 503, rootHtml: "Compiling" });
  });

  it("stops retrying as soon as cancellation is requested", async () => {
    const { sandbox, run } = sandboxWith({ port: "CLOSED\n" });
    let cancelled = false;
    const sleep = vi.fn(async () => {
      cancelled = true;
    });

    await expect(
      waitForStudioPreviewReadiness(sandbox, {
        attempts: 10,
        retryDelayMs: 1,
        sleep,
        isCancellationRequested: () => cancelled,
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
