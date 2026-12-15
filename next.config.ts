import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Nested git worktree: avoid Turbopack picking parent package-lock as workspace root.
  turbopack: { root: process.cwd() },
  /** face-api / tfjs are browser-only; avoid server bundle resolution issues on Linux CI.
   * pdf-parse must stay external — bundling picks the browser export and getText()
   * fails silently on Node (empty CV text → ~58% title-only match scores). */
  serverExternalPackages: [
    "@tensorflow/tfjs",
    "@vladmandic/face-api",
    "tesseract.js",
    "pdf-parse",
  ],
  /** Smaller client graphs for icon-heavy admin/employee shells. */
  experimental: {
    optimizePackageImports: ["react-icons", "react-icons/fa", "react-icons/fi"],
  },
  async redirects() {
    return [
      {
        source: "/",
        destination: "/auth",
        permanent: true,
      },
    ];
  },
  async headers() {
    // Allow WordPress (interactglobals.com) to iframe public careers / apply.
    // Override with CAREERS_FRAME_ANCESTORS (space-separated origins) if needed.
    const frameAncestors = (
      process.env.CAREERS_FRAME_ANCESTORS ||
      "'self' https://interactglobals.com https://www.interactglobals.com"
    ).trim();

    return [
      {
        // Model weights are static — cache hard so tab reopen loads from disk
        // instead of re-downloading several MB on every fresh session.
        source: "/models/face-api/:file*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/careers",
        headers: [
          {
            key: "Content-Security-Policy",
            value: `frame-ancestors ${frameAncestors}`,
          },
        ],
      },
      {
        source: "/careers/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: `frame-ancestors ${frameAncestors}`,
          },
        ],
      },
    ];
  },
  poweredByHeader: false,
};

export default nextConfig;
