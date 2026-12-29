import { describe, expect, it, vi } from "vitest";
import { checkPreviewCommand, dispatchStudioSandboxTool } from "@/lib/agent-loop/sandbox-tools";
import { buildBrowserDeliveryGateCommand } from "@/lib/browser-delivery-gate";

describe("model-driven Preview commands", () => {
  it.each([
    "cd /home/user/app; cat > /tmp/probe.cjs <<'EOF'\nconst {chromium}=require('/usr/local/lib/node_modules/playwright-core')\nEOF",
    "node /tmp/probe.cjs",
    "cd /tmp && ./browser-probe.py",
    "chrome --headless --dump-dom http://localhost:3000",
    "npx @playwright/test test",
    "node --no-warnings './scripts/browser-probe.mjs'",
    "npx --yes playwright test",
    "pnpm exec playwright open http://localhost:3000",
    "node_modules/.bin/playwright codegen http://localhost:3000",
    "node --input-type=module <<'END'\nimport {chromium} from 'playwright'; await chromium.launch()\nEND",
    "python3 - <<'PY'\nfrom playwright.sync_api import sync_playwright\nPY",
    "node -e \"const browser=await require('puppeteer-core').connect(opts)\"",
    "node -e \"const CDP = require('chrome-remote-interface'); CDP()\"",
    "node -e \"await page.getByRole('button').click()\"",
    "node -e \"await page.keyboard.press('ArrowUp')\"",
    "python -c \"from selenium import webdriver; webdriver.Chrome()\"",
    "node -e \"send({method:'Runtime.evaluate',params})\"",
    "node -e \"new WebSocket('ws://localhost:9222/devtools/page/abc')\"",
    "/usr/bin/chromium --headless --remote-debugging-port=9222 http://localhost:3000",
    "npx @playwright/cli click button",
    "agent-browser open http://localhost:3000",
    buildBrowserDeliveryGateCommand("http://localhost:3000"),
  ])("rejects browser probes before the command can reach the sandbox (%#)", async (command) => {
    expect(() => checkPreviewCommand(command)).toThrow(/isolated verification/);
    const run = vi.fn();
    const sandbox = { commands: { run } } as never;
    const session = { workDir: "/home/user/app" } as never;
    await expect(dispatchStudioSandboxTool(sandbox, session, "Bash", { command })).rejects.toThrow(/isolated verification/);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    "cd /home/user/app && npm run build && npm test",
    "pnpm exec vitest run tests/browser.test.ts",
    "node --test tests/controls.test.mjs",
    "npx tsc --noEmit && npx vite build",
    "curl -sS http://localhost:3000/ | head -c 512",
    "node -e \"fetch('http://localhost:3000/').then(r=>console.log(r.status))\"",
    "cat /tmp/probe.cjs",
    "node -e \"console.log(require('fs').readFileSync('playwright.log','utf8'))\"",
    "node --check /tmp/probe.cjs",
    "npm ls playwright",
    "command -v chromium",
    "node -p \"require.resolve('playwright')\"",
    "rg -n 'chromium.launch|page.click|playwright-core|puppeteer' frontend/src",
    "grep -n 'Runtime.evaluate' scripts/test.mjs | head",
    "node -p \"require.resolve('playwright-core')\"",
    "node -e \"JSON.parse(require('fs').readFileSync('.atoms-delivery.json', 'utf8'))\"",
    "node -e \"console.log(require('fs').readFileSync('/tmp/probe.cjs','utf8'))\"",
    "cat /home/user/.atoms/browser-delivery-gate.mjs",
    "npx vitest run src/browser-probe.test.ts",
  ])("keeps compilation, ordinary tests and read-only checks available (%#)", (command) => {
    expect(() => checkPreviewCommand(command)).not.toThrow();
  });
});
