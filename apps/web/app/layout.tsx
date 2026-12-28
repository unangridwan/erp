import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ErrorReporting } from "../components/error-reporting";
import { FeedbackHost } from "../components/feedback";
import { ServiceWorkerRegister } from "../components/service-worker-register";
import { I18nProvider } from "../lib/i18n";
import { THEME_INIT_SCRIPT } from "../lib/theme-script";
import "./globals.css";

export const metadata: Metadata = {
  title: "ERP",
  description: "ERP SaaS multi-tenant",
  applicationName: "ERP",
  appleWebApp: { capable: true, title: "ERP", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#1f5fbf" },
    { media: "(prefers-color-scheme: dark)", color: "#0f141b" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Atribut data-theme dipasang skrip sebelum hidrasi, jadi perbedaan atribut <html> diabaikan.
    <html lang="id" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ErrorReporting />
        <ServiceWorkerRegister />
        <I18nProvider>
          {children}
          <FeedbackHost />
        </I18nProvider>
      </body>
    </html>
  );
}
