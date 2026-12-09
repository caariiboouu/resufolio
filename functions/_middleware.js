import {
  escapeHtml,
  getByPath,
  renderCapabilities,
  renderCertifications,
  renderDemos,
  renderExperience,
  renderHighlights,
  renderHomeSectionCopy,
  renderPillars,
  renderRdCards,
  renderRichInline,
} from "./_lib/render.js";

const REWRITE_PATHS = new Set([
  "/",
  "/index.html",
  "/projects",
  "/projects/",
  "/projects/index.html",
  "/resume",
  "/resume/",
  "/resume/index.html",
]);

export async function onRequest(context) {
  const { request, env, next } = context;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return next();
  }

  const url = new URL(request.url);
  if (!REWRITE_PATHS.has(url.pathname)) {
    return next();
  }

  const response = await next();
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    return response;
  }

  if (!env || !env.CONTENT_KV) {
    return response;
  }

  let record;
  try {
    record = await env.CONTENT_KV.get("site-content", "json");
  } catch {
    return response;
  }

  const content = record && record.content ? record.content : record;
  if (!content || typeof content !== "object") {
    return response;
  }

  const sectionMap = {};
  if (content.home && Array.isArray(content.home.sections)) {
    for (const sec of content.home.sections) {
      if (sec && sec.id) sectionMap[sec.id] = sec;
    }
  }

  const rewriter = new HTMLRewriter()
    .on("html", {
      element(el) {
        const mode = content.global && content.global.perfMode;
        if (mode === "a" || mode === "b") {
          el.setAttribute("data-press-mode", mode);
        }
      },
    })
    .on("[data-cms]", {
      element(el) {
        const key = el.getAttribute("data-cms");
        const val = resolveKey(content, sectionMap, key);
        if (typeof val === "string") {
          el.setInnerContent(val);
        }
      },
    })
    .on("[data-cms-rich]", {
      element(el) {
        const key = el.getAttribute("data-cms-rich");
        const val = resolveKey(content, sectionMap, key);
        if (typeof val === "string") {
          el.setInnerContent(renderRichInline(val), { html: true });
        }
      },
    })
    .on("[data-cms-href]", {
      element(el) {
        const spec = el.getAttribute("data-cms-href");
        if (!spec) return;
        // "mailto:global.email" -> scheme "mailto:" (colon kept) + key "global.email"
        const colon = spec.indexOf(":");
        const scheme = colon === -1 ? "" : spec.slice(0, colon + 1);
        const key = colon === -1 ? spec : spec.slice(colon + 1);
        const val = resolveKey(content, sectionMap, key);
        if (typeof val === "string" && val.trim()) {
          el.setAttribute("href", scheme + val.trim());
        }
      },
    })
    .on("[data-cms-colophon-left]", {
      element(el) {
        const g = content.global || {};
        if (g.brandName && g.location) {
          el.setInnerContent(`${g.brandName} · ${g.location}`);
        }
      },
    })
    .on("[data-cms-list]", {
      element(el) {
        const listKey = el.getAttribute("data-cms-list");
        if (listKey === "home.pillars" && content.home?.pillars) {
          el.setInnerContent(renderPillars(content.home.pillars), { html: true });
        } else if (listKey?.startsWith("home.section.")) {
          const id = listKey.slice("home.section.".length);
          if (sectionMap[id]) {
            el.setInnerContent(renderHomeSectionCopy(sectionMap[id]), { html: true });
          }
        } else if (listKey === "projects.rdCards" && content.projects?.rdCards) {
          el.setInnerContent(renderRdCards(content.projects.rdCards), { html: true });
        } else if (listKey === "projects.demos" && content.projects?.demos) {
          el.setInnerContent(renderDemos(content.projects.demos), { html: true });
        } else if (listKey === "resume.capabilities" && content.resume?.capabilities) {
          el.setInnerContent(renderCapabilities(content.resume.capabilities), { html: true });
        } else if (listKey === "resume.experience" && content.resume?.experience) {
          el.setInnerContent(renderExperience(content.resume.experience), { html: true });
        } else if (listKey === "resume.highlights" && content.resume?.highlights) {
          el.setInnerContent(renderHighlights(content.resume.highlights), { html: true });
        } else if (listKey === "resume.certifications" && content.resume?.certifications) {
          el.setInnerContent(renderCertifications(content.resume.certifications), { html: true });
        }
      },
    })
    .on("meta[data-cms-meta]", {
      element(el) {
        const key = el.getAttribute("data-cms-meta");
        const val = resolveKey(content, sectionMap, key);
        if (typeof val === "string" && val.trim()) {
          el.setAttribute("content", val);
        }
      },
    });

  const rewritten = rewriter.transform(response);
  const headers = new Headers(rewritten.headers);
  headers.set("Cache-Control", "no-cache");
  return new Response(rewritten.body, {
    status: rewritten.status,
    statusText: rewritten.statusText,
    headers,
  });
}

function resolveKey(content, sectionMap, key) {
  if (!key) return undefined;
  if (key.startsWith("section:")) {
    // e.g. section:architecture.plateNum
    const rest = key.slice("section:".length);
    const dot = rest.indexOf(".");
    if (dot === -1) return undefined;
    const id = rest.slice(0, dot);
    const field = rest.slice(dot + 1);
    return sectionMap[id] ? sectionMap[id][field] : undefined;
  }
  return getByPath(content, key);
}
