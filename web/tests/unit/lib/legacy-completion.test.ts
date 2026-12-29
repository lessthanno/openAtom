import {expect, it} from "vitest";
import {visibleCompletionSummary} from "@/lib/activity/narration";
import {localizeLegacyStudioChromeCopy} from "@/lib/studioLegacyChromeCopy";

const old = "The requested changes are complete and the page passed render verification.\n\nUpdated `CLAUDE.md`, `README.md`, `backend/src/db.ts`, `backend/src/routes.ts` and 16 more.\n\nReview the result in Preview.";
const render = (text:string) => localizeLegacyStudioChromeCopy(visibleCompletionSummary(text), "zh");
it("localizes the saved completion for the user turn and keeps source paths",()=>{
  expect(render(old)).toBe("已更新 `CLAUDE.md`、`README.md`、`backend/src/db.ts`、`backend/src/routes.ts`，另有 16 个文件。请在预览中查看效果。");
  expect(localizeLegacyStudioChromeCopy(visibleCompletionSummary(old), "en")).toContain("and 16 more.");
});
it("handles single files and historical counts",()=>{
  expect(render("The requested changes are complete. Updated `src/App.vue`. Review the result in Preview.")).toBe("已更新 `src/App.vue`。请在预览中查看效果。");
  expect(render("The requested changes are complete. 1 file was updated; review the file list above and the result in Preview.")).toContain("共更新 1 个文件");
  expect(render("This run has finished. Review the activity above or the result in Preview.")).toContain("本轮已结束");
});
it("leaves quotes, prose, diagnostics and paths alone",()=>{
  for (const value of ["The requested changes are complete. You can continue.", "Quote: "+old, "Updated `README.md`.", "The requested changes are complete. Updated `a`. Review the result in Preview. Extra text."]) expect(render(value)).toBe(value);
});
