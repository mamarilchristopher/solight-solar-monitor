import type { Metadata, Viewport } from "next";
import "@fontsource-variable/archivo/wght.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "SoLight Solar Monitor",
  description: "Live solar output, savings and alerts for SoLight Solar PH systems.",
  applicationName: "SoLight Solar",
  appleWebApp: { capable: true, title: "SoLight Solar", statusBarStyle: "black-translucent" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#123f8c", viewportFit: "cover", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-PH">
      <body>{children}</body>
    </html>
  );
}
