const gameApiOrigin = "https://saif-almaarifa-api.onrender.com";
const gameSiteOrigin = "https://saif-almaarifa.onrender.com";
const proxyGameApi = process.env.NEXT_PUBLIC_API_URL === gameApiOrigin;

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_GAME_SITE_ORIGIN: proxyGameApi ? gameSiteOrigin : "" },
  experimental: { proxyTimeout: 120_000 },
  async rewrites() {
    if (!proxyGameApi) return [];
    return [
      { source: "/api/:path*", destination: `${gameApiOrigin}/api/:path*` },
      // Engine.IO uses a trailing slash upstream. A slashless public URL
      // avoids Next.js redirecting a WebSocket upgrade or a polling POST.
      { source: "/socket.io", destination: `${gameApiOrigin}/socket.io/` },
    ];
  },
};

module.exports = nextConfig;
