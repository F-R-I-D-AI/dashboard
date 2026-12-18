import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 전달할 수 있는 요청 크기(기본 10MB). 화면이 허용하는 4.5MP PNG는 10MB를 넘을 수 있다.
  experimental: { proxyClientMaxBodySize: "20mb" },
  // 브라우저는 /api/v1, /api/v2로만 요청하고 Next.js 서버가 백엔드로 전달한다.
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${process.env.BACKEND_V1_URL ?? "http://localhost:8000"}/:path*`,
      },
      {
        source: "/api/v2/:path*",
        destination: `${process.env.BACKEND_V2_URL ?? "http://localhost:8001"}/:path*`,
      },
    ];
  },
};

export default nextConfig;
