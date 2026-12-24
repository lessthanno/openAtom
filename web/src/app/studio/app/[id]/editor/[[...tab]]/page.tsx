import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WebStudio } from "@/components/chat/WebStudio";
import { isStudioSid, normalizeStudioEditorTab, studioEditorPath } from "@/lib/studioUrl";

export const metadata: Metadata = { title: "Studio" };

export default async function EditorPage({ params }: { params: Promise<{ id: string; tab?: string[] }> }) {
  const { id, tab } = await params;
  if (!isStudioSid(id)) notFound();
  return <WebStudio key={id} initialSid={id} initialTab={normalizeStudioEditorTab(tab?.[0])} studioBasePath={studioEditorPath(id)} serverSnapshot={null} />;
}
