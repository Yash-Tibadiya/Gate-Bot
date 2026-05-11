import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  serverExternalPackages: ["ws", "crypto-js"],
  experimental: {},
};

export default nextConfig;
