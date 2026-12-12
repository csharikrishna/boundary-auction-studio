import type { Metadata } from "next";
import { headers } from "next/headers";
import { ServiceWorkerRegistrar } from "../components/ServiceWorkerRegistrar";
import "./globals.css";
import "./styles/studio-archive.css";
import "./styles/lobby.css";
import "./styles/lobby-panels.css";
import "./styles/lobby-responsive.css";
import "./styles/arena-core.css";
import "./styles/arena-stage.css";
import "./styles/arena-panels.css";
import "./styles/arena-mobile.css";
import "./styles/arena-desktop.css";
import "./styles/arena-orbital.css";
import "./styles/trade-desk.css";
import "./styles/mobile-experience.css";
import "./styles/championship.css";

export const metadata: Metadata = {
  title: "Boundary — Auction Studio",
  description: "Build your franchise. Win the auction.",
  applicationName: "Boundary Auction Studio",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Boundary", statusBarStyle: "default" },
  icons: { apple: "/boundary-192.png" },
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") || undefined;
  // Preconnect only to configured HTTPS origins; no speculative private fetches.
  const origins = [...new Set([process.env.NEXT_PUBLIC_API_URL, process.env.NEXT_PUBLIC_CDN_URL].flatMap(raw => {
    try { const url = new URL(raw || ""); return url.protocol === "https:" ? [url.origin] : []; } catch { return []; }
  }))];
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {origins.map(origin => <link key={origin} rel="preconnect" href={origin} crossOrigin="anonymous" />)}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("boundary-theme");if(t==="dark"||t==="light"){document.documentElement.setAttribute("data-theme",t);}else{document.documentElement.setAttribute("data-theme","light");}}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <ServiceWorkerRegistrar />
        {children}
      </body>
    </html>
  );
}
