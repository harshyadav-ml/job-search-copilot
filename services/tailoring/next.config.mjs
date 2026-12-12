/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@copilot/contracts', '@copilot/pdf'],
  // Disable Next.js telemetry and any network calls during build
  // (font optimization makes outbound requests that fail in Docker)
  optimizeFonts: false,
  eslint: {
    ignoreDuringBuilds: false,
  },
  experimental: {
    serverComponentsExternalPackages: ['@prisma/client', '@prisma/adapter-better-sqlite3', 'better-sqlite3', '@react-pdf/renderer'],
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
