import type { NextConfig } from "next";
import path from "node:path";

// Next bakes rewrites into the build output, so this must be set at build time too.
const apiUrl = (process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3601").replace(/\/$/, "");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, ".."),
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  transpilePackages: ["@atoms-demo/harness", "@atoms-demo/decision-ui"],
  // Compression buffers small SSE frames, which would delay build progress.
  compress: false,
  // History previews can spend 210s preparing a sandbox before the first byte.
  // Keep rewrites alive through the service deadline and the client's 230s abort.
  experimental: { proxyTimeout: 240_000 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
    ];
  },
};

export default config;
