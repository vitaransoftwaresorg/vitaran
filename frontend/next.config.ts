import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  output: "standalone",
  // Offline deploy builds into .next.ready while live PM2 still serves .next.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // VPS deploy sets NEXT_DEPLOYMENT_ID at build time so clients hard-refresh after
  // cutover instead of loading stale JS chunks (blank / black page).
  ...(process.env.NEXT_DEPLOYMENT_ID
    ? { deploymentId: process.env.NEXT_DEPLOYMENT_ID }
    : {}),
  poweredByHeader: false,
  agentRules: false,
  serverExternalPackages: ["pdfjs-dist"],
  images: {
    localPatterns: [
      { pathname: "/brand/**", search: "" },
      { pathname: "/marketing/**", search: "" },
      { pathname: "/school-logos/**", search: "" },
    ],
    qualities: [70, 75, 85],
  },
  // Phone preview through ngrok. The dev server otherwise blocks that host.
  allowedDevOrigins: ["*.ngrok-free.app", "*.ngrok-free.dev", "*.ngrok.io", "*.ngrok.app"],
  turbopack: {
    root: path.dirname(fileURLToPath(import.meta.url)),
  },
  // Old marketing-site URLs (GoDaddy/Wix) still appear in Google — send them to the new app.
  async redirects() {
    return [
      { source: "/about", destination: "/", permanent: true },
      { source: "/about-us", destination: "/", permanent: true },
      { source: "/who-we-are", destination: "/", permanent: true },
      { source: "/who-we-are/:path*", destination: "/", permanent: true },
      { source: "/services", destination: "/", permanent: true },
      { source: "/services/:path*", destination: "/", permanent: true },
      { source: "/careers", destination: "/contact", permanent: true },
      { source: "/careers/:path*", destination: "/contact", permanent: true },
      { source: "/teacher-resources", destination: "/teachers-resources", permanent: true },
      { source: "/teacher-resources/:path*", destination: "/teachers-resources", permanent: true },
      { source: "/teachers-resource", destination: "/teachers-resources", permanent: true },
      { source: "/terms", destination: "/", permanent: true },
      { source: "/terms-and-conditions", destination: "/", permanent: true },
      { source: "/home", destination: "/", permanent: true },
    ];
  },
  // OMR uploads and sheet images go browser → this site → API, so phones on the ngrok/site URL never
  // need to reach the API host (localhost on the dev Mac) or pass its CORS list.
  async rewrites() {
    const api = process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/+$/, "");
    return api ? [{ source: "/omr-api/:path*", destination: `${api}/api/v1/:path*` }] : [];
  },
  experimental: {
    serverActions: { bodySizeLimit: "12mb" },
    // OMR PDFs rewrite through /omr-api — must allow large multipart bodies.
    proxyClientMaxBodySize: "500mb",
  },
};

export default nextConfig;
