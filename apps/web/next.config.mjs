/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@copilot/contracts'],
  // Disable font optimization network calls — Next.js fetches font
  // metadata from Google at build time, which fails inside Docker
  // (no outbound internet). apps/web/layout.tsx uses no next/font
  // import, but this is a safety net for future additions.
  optimizeFonts: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
