import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingIncludes: {
    "/api/payslips/*": [
      "./node_modules/@fontsource/sarabun/files/sarabun-thai-400-normal.woff",
      "./node_modules/@fontsource/sarabun/files/sarabun-thai-600-normal.woff",
      "./node_modules/@fontsource/sarabun/files/sarabun-thai-700-normal.woff",
    ],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "profile.line-scdn.net" },
    ],
  },
  experimental: {
    serverActions: { bodySizeLimit: "10mb" },
  },
};

export default withNextIntl(nextConfig);
