/** @type {import('next').NextConfig} */
const isTauriBuild = process.env.TAURI_BUILD === 'true';
const isExportBuild = process.env.NODE_ENV === 'production' || isTauriBuild;

const nextConfig = {
  reactStrictMode: true,
  distDir: isTauriBuild ? '.next-tauri' : '.next',
  output: isExportBuild ? 'export' : undefined,
  // assetPrefix must NEVER be set during next dev
  assetPrefix: undefined,
  experimental: {
    serverComponentsExternalPackages: ['pdf-parse'],
  },
  // Static export settings enabled for Cloudflare Pages (`npm run build`) and Tauri (`npm run build:tauri`)
  ...(isExportBuild && {
    images: {
      unoptimized: true,
    },
    trailingSlash: true,
  }),
};

export default nextConfig;
