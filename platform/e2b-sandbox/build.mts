/**
 * Build the E2B template used by generated apps.
 *
 *   pnpm --filter @atoms-demo/e2b-sandbox build:template [template-name]
 *
 * Requires E2B_API_KEY in the repo-root .env or the environment.
 * Copy the printed E2B_TEMPLATE_ID back into .env.
 */
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defaultBuildLogger, Template } from "e2b";

config({ path: fileURLToPath(new URL("../../.env", import.meta.url)), quiet: true });

const NODE_VERSION = "24.20.0";
const apiKey = process.env.E2B_API_KEY;
if (!apiKey) {
  console.error("Missing E2B_API_KEY. Set it in the repo-root .env.");
  process.exit(1);
}

const template = Template({
  fileContextPath: fileURLToPath(new URL(".", import.meta.url)),
  fileIgnorePatterns: ["**/node_modules/**", "**/dist/**", "**/*.log", "**/*.tsbuildinfo"],
})
  .fromImage("e2bdev/code-interpreter:latest")
  // Browser verification runs a real Chromium inside the sandbox. Baking it in keeps
  // downloads, and their failures, out of every user build.
  .aptInstall(["git", "curl", "ca-certificates", "chromium"])
  .runCmd(
    [
      "set -eux",
      `archive=node-v${NODE_VERSION}-linux-x64.tar.xz`,
      `base=https://nodejs.org/dist/v${NODE_VERSION}`,
      "cd /tmp",
      'curl -fsSLO "$base/$archive"',
      'curl -fsSLO "$base/SHASUMS256.txt"',
      'grep " $archive$" SHASUMS256.txt | sha256sum -c -',
      'sudo tar -xJf "$archive" -C /usr/local --strip-components=1',
      'rm -f "$archive" SHASUMS256.txt',
      `node --version | grep -Fx "v${NODE_VERSION}"`,
    ].join("; ")
  )
  .runCmd("sudo npm install -g playwright-core@1.55.0")
  // COPY merges into an existing directory. Rebuilds of the same template ID
  // otherwise keep deleted Next scaffold files such as app/ and lib/.
  .runCmd("sudo rm -rf /home/user/app")
  .copy("webapp-scaffold", "/home/user/app")
  // Vite, tsx, and TypeScript are preview/build tools, so install devDependencies.
  .runCmd(
    "sudo chown -R user:user /home/user/app && cd /home/user/app && npm ci --include=dev --no-audit --no-fund --legacy-peer-deps"
  );

const name = process.argv[2] ?? "atoms-demo-webapp";
const result = await Template.build(template, name, { apiKey, cpuCount: 2, memoryMB: 2048, onBuildLogs: defaultBuildLogger() });
console.log(`\nE2B_TEMPLATE_ID=${result.templateId}`);
