import type { Metadata, Viewport } from "next"

// The private video upload page. Kept out of search engines; the manifest lets
// it be added to a phone's home screen as an "Upload Videos" icon.
export const metadata: Metadata = {
  title: "Upload Videos",
  description: "Private video upload.",
  robots: { index: false, follow: false },
  manifest: "/upload.webmanifest",
  appleWebApp: { capable: true, title: "Upload Videos" },
}

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
}

export default function UploadLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children
}
