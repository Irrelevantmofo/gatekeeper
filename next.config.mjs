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
