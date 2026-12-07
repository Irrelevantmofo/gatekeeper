// Sites allowed to show the upload page inside an iframe. Everyone else is
// refused by the browser, so the page cannot be framed by a look-alike site.
const uploadEmbedOrigins = (process.env.UPLOAD_EMBED_ORIGINS || "https://creditcrb.com https://www.creditcrb.com")
  .split(/[\s,]+/)
  .filter(Boolean)
  .join(" ")

/** @type {import('next').NextConfig} */
const nextConfig = {
  // unpdf bundles a serverless PDF.js build; load it at runtime rather than
  // bundling it into the function (used by the credit-analyzer wrong-doc precheck).
  // pdfkit ships standard-font AFM data files that the bundler drops — keep it
  // external so they load from node_modules at runtime (results PDF generation).
  serverExternalPackages: ["unpdf", "pdfkit"],
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  // Only the WordPress site (and this app itself) may put /upload in an iframe.
  async headers() {
    return [
      {
        source: "/upload",
        headers: [{ key: "Content-Security-Policy", value: `frame-ancestors 'self' ${uploadEmbedOrigins}` }],
      },
    ]
  },
  // The video upload page gets its own subdomain (upload.<domain>). Visiting
  // the bare subdomain lands on the page instead of the lookup tester at "/".
  // Scoped to hosts starting "upload." so every other domain is untouched.
  async redirects() {
    return [
      {
        source: "/",
        has: [{ type: "host", value: "upload\\..*" }],
        destination: "/upload",
        permanent: false,
      },
    ]
  },
}

export default nextConfig
