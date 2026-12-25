import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PRODUCT_NAME } from "@/lib/agentIdentity";
import { KeyboardOffsetSync } from "@/components/shared/KeyboardOffsetSync";
import { ToastProvider } from "@/lib/providers/ToastWrapper";

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#f7f7f5" };

export const metadata: Metadata = {
  icons: {
    icon: [
      { url: "/brand/identity/favicon.ico", sizes: "32x32" },
      { url: "/brand/identity/favicon.svg", type: "image/svg+xml" },
    ],
    apple: "/brand/identity/apple-touch-icon.png",
  },
  title: { default: `${PRODUCT_NAME} · Describe a need, get a working app`, template: `%s · ${PRODUCT_NAME}` },
  description: "Describe what you need in a sentence. Agents plan, design, code, and verify a web app you can use and save data in.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* A document navigation needs the fragment before first paint. The root
            layout persists across client navigations, where HomePage handles it. */}
        <script
          dangerouslySetInnerHTML={{
            // Netlify may insert a newline before its hosting comment after
            // charset. React hydrates the entire document, including head.
            __html: '(()=>{const gap=document.head.querySelector("meta[charset]")?.nextSibling;if(gap?.nodeType===3&&!gap.textContent.trim()&&gap.nextSibling?.nodeType===8&&gap.nextSibling.textContent.includes("hosted on Netlify"))gap.remove()})();if (location.pathname === "/" && (location.hash === "#projects" || location.hash === "#ideas")) document.documentElement.dataset.homeView = location.hash.slice(1);',
          }}
        />
      </head>
      <body>
        <ToastProvider>
          <KeyboardOffsetSync />
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
