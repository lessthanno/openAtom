import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "studio/response-language": "src/studio/response-language.ts",
    "studio/failure-summary": "src/studio/failure-summary.ts",
  },
  format: ["esm"],
  dts: { entry: { index: "src/index.ts" } },
  sourcemap: true,
  clean: true,
  treeshake: true,
});
