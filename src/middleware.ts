import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { getToken, type JWT } from 'next-auth/jwt';
import { locales, defaultLocale } from '@/i18n';
import {
    DEFAULT_NON_UPLOAD_API_MAX_BODY_BYTES,
    authCookieNamespace,
    buildSafePlatformAdminUrl,
    buildSafeWorkspaceRedirectUrl,
    isAllowedAdminSurfaceApi,
    isApiPath,
    isLargeUploadApiPath,
    isPlatformAdminPage,
    resolveAppSurface,
    resolveRequestSurface,
    stripSupportedLocale,
} from '@/lib/app-surface';

const handleI18nRouting = createMiddleware({
    // 支持的所有语言
    locales,

    // 默认语言
    defaultLocale,

    // URL 路径策略: 始终显示语言前缀
    localePrefix: 'always',

    // 关闭自动语言检测，避免无前缀跳转触发语言漂移
    localeDetection: false
});

function platformAdminUrl(request: NextRequest, pathname?: string): URL {
    return buildSafePlatformAdminUrl({
        requestUrl: request.url,
        requestPathname: request.nextUrl.pathname,
        hostHeader: request.headers.get('host'),
        forwardedHostHeader: request.headers.get('x-forwarded-host'),
        forwardedProtoHeader: request.headers.get('x-forwarded-proto'),
        targetPathname: pathname,
    });
}

async function safeGetToken(params: {
    req: NextRequest;
    cookieName: string;
    secureCookie: boolean;
}): Promise<JWT | null> {
    try {
        return await getToken(params);
    } catch {
        // Malformed Authorization: Bearer headers or corrupt cookies must degrade to unauthenticated, never HTTP 500.
        return null;
    }
}

function isOversizedNonUploadApiRequest(request: NextRequest, pathname: string): boolean {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') {
        return false;
    }
    if (isLargeUploadApiPath(pathname)) return false;
    const rawLength = request.headers.get('content-length')?.trim();
    if (!rawLength || !/^\d+$/.test(rawLength)) return false;
    const contentLength = Number(rawLength);
    return Number.isFinite(contentLength) && contentLength > DEFAULT_NON_UPLOAD_API_MAX_BODY_BYTES;
}

export default async function middleware(request: NextRequest) {
    const configuredSurface = resolveAppSurface();
    const surface = configuredSurface === 'combined'
        ? resolveRequestSurface({
            host: request.headers.get('host'),
            forwardedHost: request.headers.get('x-forwarded-host'),
            forwardedPort: request.headers.get('x-forwarded-port'),
            urlPort: request.nextUrl.port,
        }, process.env.ADMIN_PUBLIC_PORT || '8080')
        : configuredSurface;
    const pathname = request.nextUrl.pathname;

    if (isApiPath(pathname)) {
        if (surface === 'admin' && !isAllowedAdminSurfaceApi(pathname)) {
            return NextResponse.json({ error: 'Not found on the admin service.' }, { status: 404 });
        }
        if (isOversizedNonUploadApiRequest(request, pathname)) {
            return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
        }
        return NextResponse.next();
    }

    const { locale, pathname: route } = stripSupportedLocale(pathname);
    const secureCookies = (process.env.NEXTAUTH_URL || '').startsWith('https://');
    const cookieSurface = configuredSurface === 'combined' ? surface : configuredSurface;
    let token = await safeGetToken({
        req: request,
        cookieName: `${secureCookies ? '__Secure-' : ''}${authCookieNamespace(cookieSurface)}.session-token`,
        secureCookie: secureCookies,
    });
    if (!token && configuredSurface === 'combined') {
        token = await safeGetToken({
            req: request,
            cookieName: `${secureCookies ? '__Secure-' : ''}${authCookieNamespace('combined')}.session-token`,
            secureCookie: secureCookies,
        });
    }

    if (surface === 'admin') {
        if (route === '/' || route === '/admin') {
            return NextResponse.redirect(platformAdminUrl(
                request,
                token?.role === 'super_admin' ? `/${locale}/admin/accounts` : `/${locale}/admin/signin`,
            ));
        }
        if (route === '/auth/change-password' && token?.passwordChangeRequired === true) {
            return handleI18nRouting(request);
        }
        if (route === '/auth/change-password') {
            return NextResponse.redirect(platformAdminUrl(
                request,
                token?.id ? `/${locale}/admin/accounts` : `/${locale}/admin/signin`,
            ));
        }
        return handleI18nRouting(request);
    }

    if (isPlatformAdminPage(pathname)) {
        const targetPath = route === '/admin'
            ? `/${locale}/admin/signin`
            : `/${locale}${route}`;
        return NextResponse.redirect(platformAdminUrl(request, targetPath));
    }

    if (route === '/auth/change-password' && token?.id && token.passwordChangeRequired !== true) {
        return handleI18nRouting(request);
    }

    if (token?.passwordChangeRequired === true && route !== '/auth/change-password') {
        return NextResponse.redirect(buildSafeWorkspaceRedirectUrl({
            requestUrl: request.url,
            targetPathname: `/${locale}/auth/change-password`,
        }));
    }
    return handleI18nRouting(request);
}

export const config = {
    // API 也进入中间件，以便独立 Admin 端口拒绝生产接口（包括带媒体后缀的 /api/files/*.png）。
    matcher: [
        '/api/:path*',
        // 匹配根路径和所有带语言前缀的路径
        '/',
        '/(zh|en)/:path*',
        // 匹配所有其他路径（用于重定向到带语言前缀的路径）
        '/((?!m|_next/static|_next/image|favicon.ico|.*\\.png|.*\\.jpg|.*\\.jpeg|.*\\.svg|.*\\.gif|.*\\.ico|.*\\.webp|.*\\.webm|.*\\.mp4|.*\\.mov).*)'
    ]
};
