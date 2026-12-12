/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@copilot/contracts', '@copilot/pdf'],
  // Disable font optimization network calls — Next.js fetches font
  // metadata from Google at build time, which fails inside Docker
  // (no outbound internet). apps/web/layout.tsx uses no next/font
  // import, but this is a safety net for future additions.
  optimizeFonts: false,
  eslint: {
    ignoreDuringBuilds: false,
  },
  experimental: {
    serverComponentsExternalPackages: ['better-sqlite3', '@react-pdf/renderer'],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
