import { NextResponse, type NextRequest } from "next/server";

const KNOWN_PROD_CONNECT = [
  "https://boundary-auction-api.onrender.com",
  "wss://boundary-auction-api.onrender.com",
  "https://boundary-media-cdn.boundary-auction-studio.workers.dev",
];

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const rawHost = request.headers.get("host") || request.nextUrl.host || "";
  const hostname = rawHost.split(":")[0].toLowerCase();
  const proto = (request.headers.get("x-forwarded-proto") || request.nextUrl.protocol || "https:").replace(":", "");
  const isLocalHttp =
    proto === "http" ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    /^(192\.168\.|10\.|172\.)/.test(hostname);

  const envOrigins = [
    process.env.NEXT_PUBLIC_API_URL,
    process.env.NEXT_PUBLIC_SOCKET_URL,
    process.env.NEXT_PUBLIC_CDN_URL,
  ]
    .filter(Boolean)
    .flatMap((raw) => {
      try {
        const u = new URL(String(raw));
        const wsProto = u.protocol === "https:" ? "wss:" : "ws:";
        const list = [u.origin, `${wsProto}//${u.host}`];
        if (u.hostname === "localhost") {
          list.push(`http://127.0.0.1:${u.port || 4000}`, `ws://127.0.0.1:${u.port || 4000}`);
        }
        return list;
      } catch {
        return [];
      }
    });

  const localConnect = isLocalHttp
    ? [
        "http://localhost:4000",
        "ws://localhost:4000",
        "http://127.0.0.1:4000",
        "ws://127.0.0.1:4000",
        ...(hostname ? [`http://${hostname}:4000`, `ws://${hostname}:4000`] : []),
      ]
    : [];

  const connectSrc = ["'self'", ...new Set([...KNOWN_PROD_CONNECT, ...envOrigins, ...localConnect])].join(" ");
  const imgSrc = [
    ...new Set([
      "'self'",
      "data:",
      "blob:",
      "https:",
      ...(isLocalHttp
        ? ["http://localhost:4000", "http://127.0.0.1:4000", ...(hostname ? [`http://${hostname}:4000`] : [])]
        : []),
    ]),
  ].join(" ");

  const csp = [
    `default-src 'self'`,
    `base-uri 'self'`,
    `object-src 'none'`,
    `frame-ancestors 'none'`,
    `form-action 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV !== "production" ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
    `font-src 'self' https://fonts.gstatic.com data:`,
    `img-src ${imgSrc}`,
    `connect-src ${connectSrc}`,
    `worker-src 'self'`,
    `manifest-src 'self'`,
    ...(!isLocalHttp ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  const micPolicy = process.env.NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE === "true" ? "microphone=(self)" : "microphone=()";
  response.headers.set("Permissions-Policy", `camera=(), ${micPolicy}, geolocation=()`);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|sw.js|teams/|brand/|player-images/).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
