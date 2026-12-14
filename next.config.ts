import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';
import path from 'node:path';

const withNextIntl = createNextIntlPlugin('./src/i18n.ts');

const nextConfig: NextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  webpack(config, { dev }) {
    // A local mirror may live on an iCloud-managed Desktop. Keep regenerable
    // webpack cache on an explicitly selected local disk instead of restoring
    // dataless cache packs. Production builds keep their existing defaults.
    const localCacheDir = process.env.NORI_LOCAL_CACHE_DIR?.trim()
    if (dev && localCacheDir && config.cache && typeof config.cache === 'object' && config.cache.type === 'filesystem') {
      config.cache.cacheDirectory = path.join(path.resolve(localCacheDir), config.name || 'default')
    }
    return config
  },
  // 全仓所有 next/image 均已显式使用 unoptimized，直接关闭 /_next/image 服务端图片优化器攻击面
  images: {
    unoptimized: true,
  },
  // Next 15 的 allowedDevOrigins 是顶层配置，不属于 experimental
  allowedDevOrigins: [
    'http://192.168.31.218:3000',
    'http://192.168.31.*:3000',
  ],
  experimental: {
    /**
     * Middleware 会把请求体克隆一份交给 Edge 运行时，Next 默认只克隆前
     * 10MB，超出部分被静默丢弃，导致 /api/frameos/materials 等多部分表单
     * 上传在 request.formData() 处报 "Failed to parse body as FormData."。
     * 这里放开到 220MB，覆盖素材上传接口自身的 200MB 单个文件上限；
     * 非上传接口由 middleware Content-Length 校验与 nginx 按路由收紧限制。
     */
    middlewareClientMaxBodySize: '220mb',
  },
  async headers() {
    const cspReportOnly = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "form-action 'self'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
      "connect-src 'self' https: wss:",
      "worker-src 'self' blob:",
    ].join('; ')

    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), geolocation=()' },
          { key: 'Content-Security-Policy-Report-Only', value: cspReportOnly },
        ],
      },
    ]
  },
};

export default withNextIntl(nextConfig);
