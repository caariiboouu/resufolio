export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(url) {
  const trimmed = String(url ?? "").trim();
  if (/^(https?:\/\/|mailto:|tel:|\/)/i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return "#";
}

/**
 * Safely renders limited inline formatting:
 *   [label](https://...) -> <a href="..." target="_blank" rel="noopener noreferrer">label</a>
 *   *italic*             -> <em>italic</em>
 */
export function renderRichInline(text) {
  const raw = String(text ?? "");
  const tokens = [];
  const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m;

  while ((m = linkRe.exec(raw)) !== null) {
    if (m.index > last) {
      tokens.push({ type: "text", value: raw.slice(last, m.index) });
    }
    tokens.push({ type: "link", label: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < raw.length) {
    tokens.push({ type: "text", value: raw.slice(last) });
  }

  return tokens
    .map((tok) => {
      if (tok.type === "link") {
        const href = safeHref(tok.href);
        const external = /^https?:\/\//i.test(tok.href.trim());
        const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${href}"${attrs}>${escapeHtml(tok.label)}</a>`;
      }
      // Escape plain text, then convert *italic* spans
      const escaped = escapeHtml(tok.value);
      return escaped.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    })
    .join("");
}

export function getByPath(obj, path) {
  if (!obj || !path) return undefined;
  return path.split(".").reduce((acc, key) => {
    if (acc === null || acc === undefined) return undefined;
    return acc[key];
  }, obj);
}

export function renderPillars(pillars) {
  if (!Array.isArray(pillars)) return "";
  return pillars
    .map(
      (p) => `
        <div class="pillar">
          <div class="ink-text">
            <p class="pillar-num">${escapeHtml(p.num)}</p>
            <h2>${escapeHtml(p.title)}</h2>
            <p>${renderRichInline(p.body)}</p>
          </div>
        </div>`
    )
    .join("");
}

export function renderHomeSectionCopy(section) {
  if (!section) return "";
  const paras = (Array.isArray(section.paragraphs) ? section.paragraphs : [])
    .filter((p) => String(p).trim().length > 0)
    .map((p) => `<p>${renderRichInline(p)}</p>`)
    .join("\n            ");

  const tags = (Array.isArray(section.tags) ? section.tags : [])
    .filter((t) => String(t).trim().length > 0);
  const tagHtml = tags.length
    ? `\n            <ul class="tag-list">${tags
        .map((t) => `<li>${escapeHtml(t)}</li>`)
        .join("")}</ul>`
    : "";

  const quote = String(section.quote || "").trim();
  const quoteHtml = quote
    ? `\n            <blockquote class="pull-quote">${renderRichInline(quote)}</blockquote>`
    : "";

  return `
            <p class="eyebrow">${escapeHtml(section.eyebrow)}</p>
            <h2>${renderRichInline(section.title)}</h2>
            ${paras}${tagHtml}${quoteHtml}`;
}

export function renderRdCards(cards) {
  if (!Array.isArray(cards)) return "";
  return cards
    .map(
      (c) => `
      <article class="rd-card">
        <div class="ink-bg" aria-hidden="true"></div>
        <div class="ink-text">
          <p class="rd-kicker">${escapeHtml(c.kicker)}</p>
          <h3>${escapeHtml(c.title)}</h3>
          <p>${renderRichInline(c.body)}</p>
        </div>
      </article>`
    )
    .join("");
}

function projectMedia(d) {
  const image = String(d.image || "").trim();
  if (image) {
    const src = safeHref(image);
    const alt = escapeHtml(d.imageAlt || d.title || "");
    const img = `<img src="${src}" alt="${alt}" width="1280" height="720" />`;
    const href = String(d.href || "").trim();
    if (href) {
      const external = /^https?:\/\//i.test(href);
      const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a class="project-still" href="${safeHref(href)}"${attrs}>${img}</a>`;
    }
    return `<div class="project-still">${img}</div>`;
  }
  const video = String(d.video || "").trim();
  if (!video) return "";
  return `
        <video controls preload="metadata">
          <source src="${safeHref(video)}" type="video/mp4" />
        </video>`;
}

function projectBody(body) {
  return String(body ?? "")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${renderRichInline(part)}</p>`)
    .join("\n          ");
}

function projectTitle(d) {
  const title = escapeHtml(d.title);
  const href = String(d.href || "").trim();
  if (!href) return title;
  const external = /^https?:\/\//i.test(href);
  const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
  return `<a href="${safeHref(href)}"${attrs}>${title}</a>`;
}

export function renderDemos(demos) {
  if (!Array.isArray(demos)) return "";
  return demos
    .map(
      (d) => `
      <section class="project${d.featured ? " featured" : ""}">
        <div class="ink-bg" aria-hidden="true"></div>
        ${projectMedia(d)}
        <div class="ink-text">
          <p class="project-meta">${escapeHtml(d.meta)}</p>
          <h3>${projectTitle(d)}</h3>
          ${projectBody(d.body)}
        </div>
      </section>`
    )
    .join("");
}

export function renderCapabilities(caps) {
  if (!Array.isArray(caps)) return "";
  return caps
    .map(
      (c) => `
          <div class="skill-group ink-text">
            <h3>${escapeHtml(c.title)}</h3>
            <p>${renderRichInline(c.body)}</p>
          </div>`
    )
    .join("");
}

export function renderExperience(jobs) {
  if (!Array.isArray(jobs)) return "";
  return jobs
    .map((j) => {
      const bullets = (Array.isArray(j.bullets) ? j.bullets : [])
        .filter((b) => String(b).trim().length > 0)
        .map((b) => `<li>${renderRichInline(b)}</li>`)
        .join("");
      return `
        <div class="job ink-text">
          <div class="job-row">
            <h3>${escapeHtml(j.role)}</h3>
            <p class="dates">${escapeHtml(j.dates)}</p>
          </div>
          <p class="place">${escapeHtml(j.place)}</p>
          <ul>${bullets}</ul>
        </div>`;
    })
    .join("");
}

export function renderHighlights(items) {
  if (!Array.isArray(items)) return "";
  return items
    .filter((i) => String(i).trim().length > 0)
    .map((i) => `<li>${renderRichInline(i)}</li>`)
    .join("");
}

export function renderCertifications(certs) {
  if (!Array.isArray(certs)) return "";
  return certs
    .map(
      (c) =>
        `<li><a href="${safeHref(c.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.label)}</a></li>`
    )
    .join("");
}
