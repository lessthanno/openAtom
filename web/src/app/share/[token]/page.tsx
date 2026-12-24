import type { Metadata } from "next";
import { SharedApp } from "./shared-app";

export const metadata: Metadata = {
  title: "Shared app",
  description: "Explore an interactive preview of a shared app.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedApp key={token} token={token} />;
}
