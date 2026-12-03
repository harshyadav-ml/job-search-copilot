/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@copilot/contracts'],
  // Disable Next.js telemetry and any network calls during build
  // (font optimization makes outbound requests that fail in Docker)
  optimizeFonts: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
  experimental: {
    serverComponentsExternalPackages: ['@prisma/client', '@prisma/adapter-better-sqlite3'],
  },
};

export default nextConfig;
