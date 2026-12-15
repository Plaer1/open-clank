import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Pure static export -> writes ./out, served by app.py (no Node server at runtime).
  output: "export",
  // Single-page app served at site root by app.py; clean directory URLs.
  trailingSlash: true,
  // No server = no Next image optimizer.
  images: { unoptimized: true },
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // The mind map imports the shared journal model from clank-code/static.
  turbopack: {
    root: path.resolve(__dirname, "../.."),
  },
};

export default nextConfig;
