import { isAuthenticated, jsonResponse } from "../_lib/auth.js";

async function loadDefaultContent(request, env) {
  const url = new URL("/content.json", request.url);
  const res = env && env.ASSETS
    ? await env.ASSETS.fetch(url)
    : await fetch(url);
  if (!res.ok) {
    throw new Error("Could not load default content.json");
  }
  return res.json();
}

export async function onRequestGet({ request, env }) {
  try {
    const defaults = await loadDefaultContent(request, env);
    let saved = null;
    if (env && env.CONTENT_KV) {
      saved = await env.CONTENT_KV.get("site-content", "json");
    }

    if (saved && saved.content) {
      return jsonResponse({
        content: saved.content,
        source: "kv",
        updatedAt: saved.updatedAt || null,
      });
    }

    return jsonResponse({
      content: defaults,
      source: "default",
      updatedAt: null,
    });
  } catch (err) {
    return jsonResponse({ error: String(err.message || err) }, 500);
  }
}

export async function onRequestPut({ request, env }) {
  if (!(await isAuthenticated(request, env))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env || !env.CONTENT_KV) {
    return jsonResponse(
      { error: "CONTENT_KV namespace is not bound to this Pages project." },
      503
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const content = body && body.content ? body.content : body;
  if (!content || typeof content !== "object" || !content.home || !content.projects || !content.resume) {
    return jsonResponse({ error: "Content payload must include home, projects, and resume." }, 400);
  }

  const updatedAt = new Date().toISOString();
  await env.CONTENT_KV.put(
    "site-content",
    JSON.stringify({ content, updatedAt })
  );

  return jsonResponse({ ok: true, source: "kv", updatedAt });
}

export async function onRequestDelete({ request, env }) {
  if (!(await isAuthenticated(request, env))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!env || !env.CONTENT_KV) {
    return jsonResponse({ error: "CONTENT_KV namespace is not bound." }, 503);
  }

  await env.CONTENT_KV.delete("site-content");
  const defaults = await loadDefaultContent(request, env);
  return jsonResponse({ ok: true, source: "default", content: defaults, updatedAt: null });
}
