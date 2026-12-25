"use client";

import { useState, type ReactNode } from "react";
import { PublishPanelContext } from "@/components/chat/PublishMenu";

// Keep the panel open across editor page remounts, scoped to this project.
export default function EditorLayout({ children }: { children: ReactNode }) {
  const panel = useState(false);
  return <PublishPanelContext.Provider value={panel}>{children}</PublishPanelContext.Provider>;
}
