import { expect, it } from "vitest";
import { sanitizeStudioPublicEvent, studioStopSummary } from "@/modules/app/turn/public-events";

it("localizes interrupt, stop and tool failures without revealing raw service errors", () => {
  for (const language of ["Chinese", "English"] as const) {
    const messages = [
      sanitizeStudioPublicEvent({ type: "error", code: "STUDIO_RUNTIME_INTERRUPTED", message: "private log" }, language).message,
      sanitizeStudioPublicEvent({ toolError: "private log" }, language).toolError,
      studioStopSummary(language),
      studioStopSummary(language, true),
    ];
    for (const message of messages) {
      expect(typeof message).toBe("string");
      expect(message).not.toContain("private log");
      expect(/\p{Script=Han}/u.test(String(message))).toBe(language === "Chinese");
    }
  }
});
