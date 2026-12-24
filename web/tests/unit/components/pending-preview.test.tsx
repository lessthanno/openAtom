import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewPane } from "@/components/chat/workspace/preview-pane";
import type { StudioController } from "@/components/chat/workspace/use-studio-controller";

function render(activeTab: "preview" | "code", withUrl: boolean, question = "__plan__") {
  const studio = {
    activeTab, awaitingInput: true, pendingQuestion: { questions: [{ id: question }] },
    hasPreviewUrl: withUrl, hasDisplayedPreview: false,
    iframeUrl: withUrl ? "https://ready.example.test" : "/",
    previewView: withUrl ? "ready" : "building",
    previewFiles: [], lastPreviewBootPhase: { current: "" },
  } as unknown as StudioController;
  return renderToStaticMarkup(<PreviewPane studio={studio} />);
}

describe("preview during a pending decision", () => {
  it("mounts the verified URL before the first load and on return from Code", () => {
    expect(render("preview", true)).toContain('src="https://ready.example.test"');
    expect(render("code", true)).not.toContain("<iframe");
    expect(render("preview", true)).not.toContain("Review the plan");
  });

  it("keeps a first-run decision visible without loading the starter page", () => {
    expect(render("preview", false)).toContain("Review the plan to start building");
    expect(render("preview", false, "scope")).toContain("Answer the questions to continue");
    expect(render("preview", false)).not.toContain("<iframe");
  });
});
