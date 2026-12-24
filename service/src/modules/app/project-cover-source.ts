// Embedded in the existing sandbox gate runner. No new navigation or
// filesystem writes. Use the isolated, empty probe before any interactions.
export const PROJECT_COVER_SOURCE = String.raw`
async function captureProjectCover(page, isolatedOrigin, staticPreview = false) {
  if (process.argv[5] !== "--project-cover" || gateMode !== "all") return;
  if (new URL(page.url()).origin !== (isolatedOrigin || new URL(previewUrl).origin)) return;
  // The live runner installs static-only routing in a fresh context BEFORE
  // navigation. A loopback URL alone is not evidence of an empty database.
  const staticOnly = staticPreview && !isolatedOrigin && previewUrl === "http://127.0.0.1:3000";
  // A gate without a probe cannot prove that its initial page is private
  // data free. Defer to the next normal preview instead of storing a blank.
  if (!staticOnly && (!isolatedOrigin || new URL(isolatedOrigin).hostname !== "127.0.0.1")) return;
  const privateAreas = [
    "input", "textarea", "select", "[contenteditable]", "pre", "code", "tbody", "[role=row]", "[role=gridcell]",
    "iframe", "video", "canvas", "object", "embed", "[data-private]", "[data-sensitive]", "[data-user-content]",
    "[aria-autocomplete]", "[autocomplete]", "[class*=avatar i]", "[class*=profile i]", "[class*=message i]",
    "[class*=record i]", "[class*=comment i]", "nextjs-portal",
    "[data-record-id]", "[data-user-id]", "[data-avatar]", "[data-username]", "[data-identity]", "[data-personal]",
    "[class*=username i]", "[class*=user-name i]", "[class*=identity i]", "[class*=account i]", "[class*=author i]",
    "[class*=user-info i]", "[class*=user-menu i]", "[class*=personal i]", "[class*=contact i]", "[class*=email i]",
    "[aria-label*=avatar i]", "[aria-label*=profile i]", "[alt*=avatar i]", "[alt*=profile i]", "[alt*=头像]",
    "[src*=avatar i]", "[src*=profile i]", "[src*='/uploads/']", "[href^='mailto:']", "[href^='tel:']",
    ...(staticOnly ? [
      "li:not(nav li,header li,footer li)", "[role=listitem]", "dd", "address", "output", "td",
      "[data-entry]", "[data-row]", "[data-item-id]", "[class*=entry i]", "[class*=transaction i]",
      "[class*=history i]", "[class*=customer i]", "[class*=patient i]", "[class*=note-body i]",
      "[class*=user-card i]", "[class*=user-badge i]", "[class*=display-name i]", "[class*=displayName i]",
      "[class*=owner i]", "[class*=member i]", "[class*=badge-user i]", "[class*=greeting i]",
      "[id*=avatar i]", "[id*=username i]", "[id*=profile i]", "[data-testid*=avatar i]",
      "img[src^='blob:']", "img[src^='data:image/jpeg']", "img[src^='data:image/png']",
    ] : []),
  ].join(",");
  const sheet = [
    // A generated form can echo a saved name in a label or plain text.
    staticOnly ? "form,[role=form]{visibility:hidden !important} :is(form,[role=form]) :is(button,[role=button]){visibility:visible !important}" : "",
    privateAreas + " {visibility:hidden !important;opacity:0 !important}",
  ].join("\n");
  const sensitive = /[\w.+-]+@[\w.-]+\.[a-z]+|(?:\+?\d[\s().-]*){7,}|\b(?:password|secret|token|api[_ -]?key|bearer|signed in as|logged in as|welcome back)\b|(?:^|\s)@[\w.-]{2,}|\b(?:hello|hi|welcome),?\s+(?!to\b)[A-Z][\w.-]+\b|\b(?:owner|user|name|account)\s*[:/]|[a-z0-9_-]{25,}|密码|密钥|令牌|用户名|欢迎回来|你好[，,]/i;
  const pixels = await page.screenshot({
    type: "jpeg", quality: 75, timeout: 1800, style: sheet, fullPage: false,
    mask: [page.getByText(sensitive)], maskColor: "#e7e7e5",
  });
  // Never pass the screenshot to code running on the generated origin.
  const blank = await page.context().newPage();
  try {
    const jpeg = await blank.evaluate(async raw => {
      const image = new Image();
      image.src = "data:image/jpeg;base64," + raw;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 384;
      canvas.height = 240;
      const brush = canvas.getContext("2d");
      brush.imageSmoothingQuality = "high";
      brush.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.72).split(",")[1];
    }, pixels.toString("base64"));
    if (jpeg && jpeg.length <= 32768) evidence.projectCover = jpeg;
  } finally {
    await blank.close();
  }
}
`;
