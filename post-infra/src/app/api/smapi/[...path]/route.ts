import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RouteContext = {
  params: Promise<{ path?: string[] }>;
};

const SMAPI_BASE_URL = process.env.SMAPI_BASE_URL ?? "http://localhost:5002/api";
const PROXY_TIMEOUT_MS = 300_000;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export async function GET(request: NextRequest, context: RouteContext) {
  return proxySmapiRequest(request, context);
}

export async function POST(request: NextRequest, context: RouteContext) {
  return proxySmapiRequest(request, context);
}

export async function PUT(request: NextRequest, context: RouteContext) {
  return proxySmapiRequest(request, context);
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  return proxySmapiRequest(request, context);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  return proxySmapiRequest(request, context);
}

async function proxySmapiRequest(request: NextRequest, context: RouteContext) {
  const params = await Promise.resolve(context.params);
  const path = params.path?.map(encodeURIComponent).join("/") ?? "";
  const controllerName = params.path?.[0]?.toLowerCase();
  if (controllerName === "backup") {
    return NextResponse.json(
      { success: false, message: "Backup downloads must use the protected backup route." },
      { status: 403 }
    );
  }

  if (hasRequestBody(request.method) && request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ success: false, message: "Cross-site request refused." }, { status: 403 });
  }

  const incomingUrl = new URL(request.url);
  const pageIdsOnly = request.method === 'GET' && path.toLowerCase() === 'pages/facebook'
    && incomingUrl.searchParams.get('view') === 'ids';
  const metaAppPagesView = request.method === 'GET' && path.toLowerCase() === 'pages/facebook'
    && incomingUrl.searchParams.get('view') === 'meta-app-pages';
  const reconnectView = request.method === 'GET' && path.toLowerCase() === 'pages/facebook'
    && incomingUrl.searchParams.get('view') === 'reconnect';
  const reconnectId = reconnectView ? incomingUrl.searchParams.get('pageId') : null;
  const privateHeaders = { 'Cache-Control': 'no-store' };
  if (reconnectView) {
    if (!/(^|;\s*)auth_token=[^;\s]+/.test(request.headers.get('cookie') ?? '')) {
      return NextResponse.json({ success: false }, { status: 401, headers: privateHeaders });
    }
    if (!reconnectId || !/^[0-9]{1,30}$/.test(reconnectId)) {
      return NextResponse.json({ success: false }, { status: 400, headers: privateHeaders });
    }
    incomingUrl.search = '';
  }
  if (pageIdsOnly) incomingUrl.searchParams.delete('view');
  if (metaAppPagesView) {
    if (!request.cookies.get("auth_token")?.value) {
      return NextResponse.json({ success: false }, { status: 401, headers: privateHeaders });
    }
    incomingUrl.search = "";
  }

  const targetUrl = `${SMAPI_BASE_URL.replace(/\/$/, "")}/${path}${incomingUrl.search}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  try {
    const response = await fetch(targetUrl, {
      method: request.method,
      headers: buildForwardHeaders(request),
      body: hasRequestBody(request.method) ? await request.arrayBuffer() : undefined,
      cache: "no-store",
      signal: controller.signal,
    });

    if (reconnectView) {
      if (!response.ok) return NextResponse.json({ success: false }, { status: 502, headers: privateHeaders });
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) return NextResponse.json({ success: false }, { status: 502, headers: privateHeaders });
      const matches = rows.filter(row => row && typeof row === 'object' && row.pageId === reconnectId);
      if (matches.length !== 1) return NextResponse.json({ success: false }, { status: matches.length ? 409 : 404, headers: privateHeaders });
      const { id, userId, pageId, pageName, category, avatarUrl, facebookMetaAppId } = matches[0];
      // Deliberately do not forward any existing token or the raw backend record.
      return NextResponse.json({ id, userId, pageId, pageName, category, avatarUrl, facebookMetaAppId }, { headers: privateHeaders });
    }
    if (metaAppPagesView) {
      if (!response.ok) return NextResponse.json({ success: false }, { status: response.status, headers: privateHeaders });
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) return NextResponse.json({ success: false }, { status: 502, headers: privateHeaders });
      const pages = rows.flatMap((row: unknown) => {
        if (!row || typeof row !== "object") return [];
        const { id, pageId, userId, pageName, facebookMetaAppId } = row as Record<string, unknown>;
        if (typeof id !== "number" || !Number.isSafeInteger(id) || typeof pageId !== "string"
          || !pageId || typeof userId !== "string" || !userId || typeof pageName !== "string") return [];
        return [{ id, pageId, userId, pageName, facebookMetaAppId: typeof facebookMetaAppId === "number" ? facebookMetaAppId : null }];
      });
      return NextResponse.json(pages, { headers: privateHeaders });
    }

    if (pageIdsOnly) {
      const headers = { 'Cache-Control': 'no-store' };
      if (!response.ok) return NextResponse.json({ success: false }, { status: response.status, headers });
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) return NextResponse.json({ success: false }, { status: 502, headers });
      const ids = rows.flatMap((row: unknown) => {
        if (!row || typeof row !== 'object' || !('pageId' in row) || typeof row.pageId !== 'string') return [];
        const id = row.pageId.trim();
        return /^[0-9]{1,30}$/.test(id) ? [id] : [];
      });
      return NextResponse.json({ pageIds: [...new Set(ids)] }, { headers });
    }

    return new NextResponse(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: buildResponseHeaders(response.headers),
    });
  } catch (error) {
    if (pageIdsOnly || reconnectView || metaAppPagesView) return NextResponse.json({ success: false }, { status: 502, headers: { "Cache-Control": "no-store" } });
    console.error("SMAPI proxy request failed", error);

    const detail = error instanceof Error ? error.message : "Unknown proxy error";
    const message = error instanceof Error && error.name === "AbortError"
      ? "SMAPI backend request timed out after 5 minutes."
      : `Could not connect to the SMAPI backend server. ${detail}`;

    return NextResponse.json({ success: false, message }, { status: 504 });
  } finally {
    clearTimeout(timeout);
  }
}

function buildForwardHeaders(request: NextRequest) {
  const headers = request.headers;
  const forwarded = new Headers();

  headers.forEach((value, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      if (key.toLowerCase() !== "cookie" && key.toLowerCase() !== "x-postinfra-session") {
        forwarded.set(key, value);
      }
    }
  });

  const token = request.cookies.get("auth_token")?.value;
  if (token) forwarded.set("x-postinfra-session", `Bearer ${token}`);

  return forwarded;
}

function buildResponseHeaders(headers: Headers) {
  const forwarded = new Headers();

  headers.forEach((value, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      if (key.toLowerCase() !== "cookie" && key.toLowerCase() !== "x-postinfra-session") {
        forwarded.set(key, value);
      }
    }
  });

  return forwarded;
}

function hasRequestBody(method: string) {
  return method !== "GET" && method !== "HEAD";
}
