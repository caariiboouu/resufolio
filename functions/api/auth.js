import {
  clearSessionCookie,
  createSessionCookie,
  isAuthenticated,
  jsonResponse,
  verifyPassword,
} from "../_lib/auth.js";

export async function onRequestGet({ request, env }) {
  const authenticated = await isAuthenticated(request, env);
  return jsonResponse({
    authenticated,
    configured: Boolean(env && env.ADMIN_PASSWORD),
    kvBound: Boolean(env && env.CONTENT_KV),
  });
}

export async function onRequestPost({ request, env }) {
  if (!env || !env.ADMIN_PASSWORD) {
    return jsonResponse(
      { error: "ADMIN_PASSWORD is not configured in Cloudflare Pages environment variables." },
      503
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  const ok = await verifyPassword(body?.password, env.ADMIN_PASSWORD);
  if (!ok) {
    return jsonResponse({ error: "Incorrect passphrase." }, 401);
  }

  const cookie = await createSessionCookie(request, env.ADMIN_PASSWORD);
  return jsonResponse(
    { ok: true, authenticated: true },
    200,
    { "Set-Cookie": cookie }
  );
}

export async function onRequestDelete({ request }) {
  return jsonResponse(
    { ok: true, authenticated: false },
    200,
    { "Set-Cookie": clearSessionCookie(request) }
  );
}
