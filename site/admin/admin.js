(function () {
  "use strict";

  const PLATE_META = {
    architecture: { img: "/illustrations/plate-2-architecture.webp", dark: true },
    tactile: { img: "/illustrations/plate-3-tactile.webp", dark: false },
    systems: { img: "/illustrations/plate-4-systems.webp", dark: true },
    workflows: { img: "/illustrations/plate-5-workflows.webp", dark: false },
    physical: { img: "/illustrations/plate-6-physical.webp", dark: false },
  };

  let state = {
    content: null,
    source: "default",
    updatedAt: null,
    dirty: false,
    activeTab: "home",
    kvBound: true,
  };

  const els = {
    loginGate: document.getElementById("loginGate"),
    setupBanner: document.getElementById("setupBanner"),
    loginForm: document.getElementById("loginForm"),
    passwordInput: document.getElementById("passwordInput"),
    loginError: document.getElementById("loginError"),
    editorShell: document.getElementById("editorShell"),
    statusWrap: document.getElementById("statusWrap"),
    sourcePill: document.getElementById("sourcePill"),
    headerModeSwitch: document.getElementById("headerModeSwitch"),
    dirtyPill: document.getElementById("dirtyPill"),
    headerActions: document.getElementById("headerActions"),
    publishBtn: document.getElementById("publishBtn"),
    resetBtn: document.getElementById("resetBtn"),
    exportBtn: document.getElementById("exportBtn"),
    logoutBtn: document.getElementById("logoutBtn"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  function showToast(msg, isError = false) {
    els.toast.textContent = msg;
    els.toast.classList.toggle("is-error", isError);
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 3400);
  }

  function markDirty(val = true) {
    state.dirty = val;
    els.dirtyPill.hidden = !val;
  }

  function updateStatusPill() {
    if (state.source === "kv") {
      const stamp = state.updatedAt
        ? " · " + new Date(state.updatedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
        : "";
      els.sourcePill.textContent = "Live KV" + stamp;
      els.sourcePill.classList.add("is-kv");
    } else {
      els.sourcePill.textContent = "Git Default";
      els.sourcePill.classList.remove("is-kv");
    }
  }

  function h(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        el.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === null || child === undefined) continue;
      el.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return el;
  }

  function textField(label, value, onChange, type = "text") {
    const input = h("input", { type, value: value ?? "" });
    input.addEventListener("input", () => {
      onChange(input.value);
      markDirty(true);
    });
    return h("label", { class: "field" }, [h("span", { text: label }), input]);
  }

  function areaField(label, value, onChange, rows = 3) {
    const ta = h("textarea", { rows });
    ta.value = value ?? "";
    ta.addEventListener("input", () => {
      onChange(ta.value);
      markDirty(true);
    });
    return h("label", { class: "field" }, [h("span", { text: label }), ta]);
  }

  function groupCard(title, subtitle, bodyNodes, thumb) {
    const leftChildren = [];
    if (thumb) {
      leftChildren.push(
        h("img", {
          src: thumb.img,
          alt: "",
          class: "ed-thumb" + (thumb.dark ? " is-dark" : ""),
        })
      );
    }
    leftChildren.push(
      h("div", {}, [
        h("h2", { text: title }),
        subtitle ? h("p", { text: subtitle }) : null,
      ])
    );
    return h("section", { class: "ed-group" }, [
      h("div", { class: "ed-group-head" }, [
        h("div", { class: "ed-group-head-left" }, leftChildren),
      ]),
      h("div", { class: "ed-stack" }, bodyNodes),
    ]);
  }

  // ---- TAB RENDERERS ----

  function renderHomePanel(root) {
    root.innerHTML = "";
    const home = state.content.home;

    // Hero
    root.appendChild(
      groupCard(
        "Hero Masthead",
        "Plate I · Top of Homepage",
        [
          h("div", { class: "ed-grid-2" }, [
            textField("Eyebrow", home.hero.eyebrow, (v) => (home.hero.eyebrow = v)),
            textField("Page <title>", home.metaTitle, (v) => (home.metaTitle = v)),
          ]),
          textField("Headline (*italic* supported)", home.hero.headline, (v) => (home.hero.headline = v)),
          areaField("Lead Copy", home.hero.lead, (v) => (home.hero.lead = v), 3),
          h("div", { class: "ed-grid-2" }, [
            textField("Primary CTA Label", home.hero.primaryCta, (v) => (home.hero.primaryCta = v)),
            textField("Secondary CTA Label", home.hero.secondaryCta, (v) => (home.hero.secondaryCta = v)),
          ]),
          h("div", { class: "ed-grid-2" }, [
            textField("Plate Number", home.hero.plateNum, (v) => (home.hero.plateNum = v)),
            textField("Plate Caption", home.hero.plateCaption, (v) => (home.hero.plateCaption = v)),
          ]),
          areaField("SEO Meta Description", home.metaDescription, (v) => (home.metaDescription = v), 2),
        ],
        { img: "/illustrations/plate-1-hero.webp", dark: false }
      )
    );

    // 3 Pillars
    const pillarNodes = home.pillars.map((p, idx) =>
      h("div", { class: "ed-item" }, [
        h("div", { class: "ed-item-bar" }, [
          h("span", { class: "ed-item-label", text: `Pillar ${idx + 1}` }),
        ]),
        h("div", { class: "ed-stack" }, [
          h("div", { class: "ed-grid-2" }, [
            textField("Number / Kicker", p.num, (v) => (p.num = v)),
            textField("Heading", p.title, (v) => (p.title = v)),
          ]),
          areaField("Body", p.body, (v) => (p.body = v), 2),
        ]),
      ])
    );
    root.appendChild(groupCard("Principles Band", "Three-column charcoal strip", pillarNodes));

    // 5 Plate Sections
    home.sections.forEach((sec) => {
      const meta = PLATE_META[sec.id] || null;
      const paraText = (sec.paragraphs || []).join("\n\n");
      const tagsText = (sec.tags || []).join(", ");

      root.appendChild(
        groupCard(
          sec.title || sec.id,
          `${sec.plateNum || ""} · ${sec.plateCaption || ""}`,
          [
            h("div", { class: "ed-grid-2" }, [
              textField("Eyebrow", sec.eyebrow, (v) => (sec.eyebrow = v)),
              textField("Section Heading", sec.title, (v) => (sec.title = v)),
            ]),
            areaField(
              "Paragraphs (separate paragraphs with a blank line)",
              paraText,
              (v) => {
                sec.paragraphs = v
                  .split(/\n\s*\n/)
                  .map((s) => s.trim())
                  .filter(Boolean);
              },
              5
            ),
            textField(
              "Skill Tags (comma-separated, leave blank to hide)",
              tagsText,
              (v) => {
                sec.tags = v
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
              }
            ),
            areaField(
              "Pull Quote (optional)",
              sec.quote || "",
              (v) => (sec.quote = v),
              2
            ),
            h("div", { class: "ed-grid-2" }, [
              textField("Plate Number", sec.plateNum, (v) => (sec.plateNum = v)),
              textField("Plate Caption", sec.plateCaption, (v) => (sec.plateCaption = v)),
            ]),
          ],
          meta
        )
      );
    });

    // Homepage Footer
    root.appendChild(
      groupCard("Homepage Footer & Colophon", "Closing call to action", [
        textField("Heading", home.footer.heading, (v) => (home.footer.heading = v)),
        areaField("Body", home.footer.body, (v) => (home.footer.body = v), 2),
        textField("Colophon Right Note", home.footer.colophonRight, (v) => (home.footer.colophonRight = v)),
      ])
    );
  }

  function renderProjectsPanel(root) {
    root.innerHTML = "";
    const proj = state.content.projects;

    root.appendChild(
      groupCard("Projects Header", "/projects/", [
        h("div", { class: "ed-grid-2" }, [
          textField("Eyebrow", proj.header.eyebrow, (v) => (proj.header.eyebrow = v)),
          textField("Page Title", proj.header.title, (v) => (proj.header.title = v)),
        ]),
        areaField("Intro Copy", proj.header.lead, (v) => (proj.header.lead = v), 2),
      ])
    );

    // Current Focus & R&D Cards
    const rdNodes = [
      h("div", { class: "ed-grid-2" }, [
        textField("Section Heading", proj.rdHeading, (v) => (proj.rdHeading = v)),
        textField("Date / Right Label", proj.rdSpan, (v) => (proj.rdSpan = v)),
      ]),
      ...proj.rdCards.map((card, idx) =>
        h("div", { class: "ed-item" }, [
          h("div", { class: "ed-item-bar" }, [
            h("span", { class: "ed-item-label", text: `R&D Card ${idx + 1}` }),
            h("div", { class: "ed-item-controls" }, [
              idx > 0
                ? h("button", {
                    type: "button",
                    class: "mini-btn",
                    text: "↑",
                    onClick: () => {
                      [proj.rdCards[idx - 1], proj.rdCards[idx]] = [proj.rdCards[idx], proj.rdCards[idx - 1]];
                      markDirty(true);
                      renderProjectsPanel(root);
                    },
                  })
                : null,
              idx < proj.rdCards.length - 1
                ? h("button", {
                    type: "button",
                    class: "mini-btn",
                    text: "↓",
                    onClick: () => {
                      [proj.rdCards[idx + 1], proj.rdCards[idx]] = [proj.rdCards[idx], proj.rdCards[idx + 1]];
                      markDirty(true);
                      renderProjectsPanel(root);
                    },
                  })
                : null,
              h("button", {
                type: "button",
                class: "mini-btn danger",
                text: "Remove",
                onClick: () => {
                  proj.rdCards.splice(idx, 1);
                  markDirty(true);
                  renderProjectsPanel(root);
                },
              }),
            ]),
          ]),
          h("div", { class: "ed-stack" }, [
            h("div", { class: "ed-grid-2" }, [
              textField("Kicker", card.kicker, (v) => (card.kicker = v)),
              textField("Title", card.title, (v) => (card.title = v)),
            ]),
            areaField("Description", card.body, (v) => (card.body = v), 3),
          ]),
        ])
      ),
      h("button", {
        type: "button",
        class: "add-btn",
        text: "+ Add R&D Card",
        onClick: () => {
          proj.rdCards.push({ kicker: "New Track", title: "Project Title", body: "" });
          markDirty(true);
          renderProjectsPanel(root);
        },
      }),
    ];
    root.appendChild(groupCard("Current Focus & R&D", "Dark charcoal cards", rdNodes));

    // Video Demos
    const demoNodes = [
      h("div", { class: "ed-grid-2" }, [
        textField("Section Heading", proj.demosHeading, (v) => (proj.demosHeading = v)),
        textField("Right Label", proj.demosSpan, (v) => (proj.demosSpan = v)),
      ]),
      ...proj.demos.map((demo, idx) => {
        const chk = h("input", { type: "checkbox", checked: Boolean(demo.featured) });
        chk.addEventListener("change", () => {
          demo.featured = chk.checked;
          markDirty(true);
        });
        return h("div", { class: "ed-item" }, [
          h("div", { class: "ed-item-bar" }, [
            h("span", {
              class: "ed-item-label",
              text: `Demo ${idx + 1} · ${(demo.image || demo.video || demo.title || "").split("/").pop()}`,
            }),
            h("label", { class: "field-check" }, [chk, h("span", { text: "Full-width featured" })]),
          ]),
          h("div", { class: "ed-stack" }, [
            h("div", { class: "ed-grid-2" }, [
              textField("Meta / Tech Stack", demo.meta, (v) => (demo.meta = v)),
              textField("Title", demo.title, (v) => (demo.title = v)),
            ]),
            areaField("Description", demo.body, (v) => (demo.body = v), 2),
            textField("Link URL", demo.href || "", (v) => (demo.href = v)),
            textField("Still Image Path", demo.image || "", (v) => (demo.image = v)),
            textField("Video File Path", demo.video || "", (v) => (demo.video = v)),
          ]),
        ]);
      }),
    ];
    root.appendChild(groupCard("Shipped Interfaces & Video Demos", "Recorded walkthrough cards", demoNodes));

    root.appendChild(
      groupCard("Projects Footer", "Bottom callout", [
        textField("Heading", proj.footer.heading, (v) => (proj.footer.heading = v)),
        areaField("Body", proj.footer.body, (v) => (proj.footer.body = v), 2),
      ])
    );
  }

  function renderResumePanel(root) {
    root.innerHTML = "";
    const res = state.content.resume;

    root.appendChild(
      groupCard("Resume Header", "/resume/", [
        textField("Role Subtitle", res.subtitle, (v) => (res.subtitle = v)),
      ])
    );

    // Core Capabilities
    const capNodes = [
      ...res.capabilities.map((cap, idx) =>
        h("div", { class: "ed-item" }, [
          h("div", { class: "ed-item-bar" }, [
            h("span", { class: "ed-item-label", text: `Capability Group ${idx + 1}` }),
            h("button", {
              type: "button",
              class: "mini-btn danger",
              text: "Remove",
              onClick: () => {
                res.capabilities.splice(idx, 1);
                markDirty(true);
                renderResumePanel(root);
              },
            }),
          ]),
          h("div", { class: "ed-stack" }, [
            textField("Group Title", cap.title, (v) => (cap.title = v)),
            areaField("Skills List", cap.body, (v) => (cap.body = v), 2),
          ]),
        ])
      ),
      h("button", {
        type: "button",
        class: "add-btn",
        text: "+ Add Capability Group",
        onClick: () => {
          res.capabilities.push({ title: "New Group", body: "" });
          markDirty(true);
          renderResumePanel(root);
        },
      }),
    ];
    root.appendChild(groupCard("Core Capabilities", "Two-column capability grid", capNodes));

    // Experience
    const jobNodes = [
      ...res.experience.map((job, idx) =>
        h("div", { class: "ed-item" }, [
          h("div", { class: "ed-item-bar" }, [
            h("span", { class: "ed-item-label", text: job.role || `Role ${idx + 1}` }),
            h("div", { class: "ed-item-controls" }, [
              idx > 0
                ? h("button", {
                    type: "button",
                    class: "mini-btn",
                    text: "↑",
                    onClick: () => {
                      [res.experience[idx - 1], res.experience[idx]] = [res.experience[idx], res.experience[idx - 1]];
                      markDirty(true);
                      renderResumePanel(root);
                    },
                  })
                : null,
              idx < res.experience.length - 1
                ? h("button", {
                    type: "button",
                    class: "mini-btn",
                    text: "↓",
                    onClick: () => {
                      [res.experience[idx + 1], res.experience[idx]] = [res.experience[idx], res.experience[idx + 1]];
                      markDirty(true);
                      renderResumePanel(root);
                    },
                  })
                : null,
              h("button", {
                type: "button",
                class: "mini-btn danger",
                text: "Remove",
                onClick: () => {
                  res.experience.splice(idx, 1);
                  markDirty(true);
                  renderResumePanel(root);
                },
              }),
            ]),
          ]),
          h("div", { class: "ed-stack" }, [
            h("div", { class: "ed-grid-2" }, [
              textField("Role Title", job.role, (v) => (job.role = v)),
              textField("Dates", job.dates, (v) => (job.dates = v)),
            ]),
            textField("Company & Location", job.place, (v) => (job.place = v)),
            areaField(
              "Bullet Points (one bullet per line)",
              (job.bullets || []).join("\n"),
              (v) => {
                job.bullets = v
                  .split("\n")
                  .map((s) => s.trim())
                  .filter(Boolean);
              },
              4
            ),
          ]),
        ])
      ),
      h("button", {
        type: "button",
        class: "add-btn",
        text: "+ Add Experience Role",
        onClick: () => {
          res.experience.unshift({
            role: "New Role",
            dates: "2026 – Present",
            place: "Company · Oklahoma City, OK",
            bullets: [""],
          });
          markDirty(true);
          renderResumePanel(root);
        },
      }),
    ];
    root.appendChild(groupCard("Experience", "Career timeline", jobNodes));

    // Highlights
    root.appendChild(
      groupCard("Selected Highlights", "One highlight per line ([label](https://...) links supported)", [
        areaField(
          "Highlights",
          (res.highlights || []).join("\n"),
          (v) => {
            res.highlights = v
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean);
          },
          5
        ),
      ])
    );

    // Certifications
    const certNodes = [
      ...res.certifications.map((cert, idx) =>
        h("div", { class: "ed-item" }, [
          h("div", { class: "ed-item-bar" }, [
            h("span", { class: "ed-item-label", text: `Certification ${idx + 1}` }),
            h("button", {
              type: "button",
              class: "mini-btn danger",
              text: "Remove",
              onClick: () => {
                res.certifications.splice(idx, 1);
                markDirty(true);
                renderResumePanel(root);
              },
            }),
          ]),
          h("div", { class: "ed-grid-2" }, [
            textField("Label", cert.label, (v) => (cert.label = v)),
            textField("Credential URL", cert.url, (v) => (cert.url = v), "url"),
          ]),
        ])
      ),
      h("button", {
        type: "button",
        class: "add-btn",
        text: "+ Add Certification",
        onClick: () => {
          res.certifications.push({ label: "New Certification", url: "https://" });
          markDirty(true);
          renderResumePanel(root);
        },
      }),
    ];
    root.appendChild(groupCard("Certifications", "Verified credential links", certNodes));

    root.appendChild(
      groupCard("Resume Footer", "Bottom callout", [
        textField("Heading", res.footer.heading, (v) => (res.footer.heading = v)),
        areaField("Body", res.footer.body, (v) => (res.footer.body = v), 2),
      ])
    );
  }

  function currentPerfMode() {
    const m = state.content && state.content.global && state.content.global.perfMode;
    return m === "a" ? "a" : "b";
  }

  function syncModeSwitchUI() {
    const mode = currentPerfMode();
    if (els.headerModeSwitch) {
      els.headerModeSwitch.querySelectorAll(".mode-btn").forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.mode === mode);
      });
    }
    document.querySelectorAll(".ab-card[data-mode]").forEach((card) => {
      card.classList.toggle("is-active", card.dataset.mode === mode);
    });
  }

  function setPerfMode(mode) {
    if (!state.content || !state.content.global) return;
    if (mode !== "a" && mode !== "b") return;
    if (currentPerfMode() === mode) return;
    state.content.global.perfMode = mode;
    markDirty(true);
    syncModeSwitchUI();
  }

  function renderGlobalPanel(root) {
    root.innerHTML = "";
    const g = state.content.global;
    const mode = currentPerfMode();

    const makeModeCard = (id, title, badge, desc) =>
      h(
        "button",
        {
          type: "button",
          class: "ab-card" + (mode === id ? " is-active" : ""),
          "data-mode": id,
          onClick: () => setPerfMode(id),
        },
        [
          h("div", { class: "ab-card-head" }, [
            h("h3", { text: title }),
            h("span", { class: "ab-badge", text: badge }),
          ]),
          h("p", { text: desc }),
        ]
      );

    root.appendChild(
      groupCard(
        "Ink Engine Mode (A / B)",
        "Switch live site renderer between current baseline and optimized pipeline",
        [
          h("div", { class: "ab-grid" }, [
            makeModeCard(
              "a",
              "Mode A · Current",
              "Baseline",
              "Full-DPR (up to 2x) WebGL veil stage, 640px overbleed, per-fragment 6-10 octave analytical simplex noise, full-buffer clears, eager all-plate warmup."
            ),
            makeModeCard(
              "b",
              "Mode B · Proposed",
              "Optimized",
              "Pre-baked 512x512 seamless GPU noise atlas, 1x veil DPR (live DOM stays full Retina), scissor dirty-rect clears, redundant frame skipping, occluded-child culling, lazy idle plate warmup."
            ),
          ]),
          h("div", { class: "ab-preview-row" }, [
            h("span", { text: "Compare without publishing:" }),
            h("a", { href: "/?perf=a", target: "_blank", rel: "noopener noreferrer", text: "Preview Mode A ↗" }),
            h("a", { href: "/?perf=b", target: "_blank", rel: "noopener noreferrer", text: "Preview Mode B ↗" }),
            h("a", { href: "/projects/?perf=b", target: "_blank", rel: "noopener noreferrer", text: "Projects B ↗" }),
            h("a", { href: "/resume/?perf=b", target: "_blank", rel: "noopener noreferrer", text: "Resume B ↗" }),
          ]),
        ]
      )
    );

    root.appendChild(
      groupCard("Brand & Contact", "Shared across header, footer, and resume", [
        h("div", { class: "ed-grid-2" }, [
          textField("Brand Name", g.brandName, (v) => (g.brandName = v)),
          textField("Header Tagline", g.tagline, (v) => (g.tagline = v)),
        ]),
        h("div", { class: "ed-grid-2" }, [
          textField("Email", g.email, (v) => (g.email = v), "email"),
          textField("Location", g.location, (v) => (g.location = v)),
        ]),
        h("div", { class: "ed-grid-2" }, [
          textField("Phone Display", g.phone, (v) => (g.phone = v)),
          textField("Phone Link (+1...)", g.phoneHref, (v) => (g.phoneHref = v)),
        ]),
        h("div", { class: "ed-grid-2" }, [
          textField("GitHub Display Label", g.githubLabel, (v) => (g.githubLabel = v)),
          textField("GitHub URL", g.githubUrl, (v) => (g.githubUrl = v), "url"),
        ]),
      ])
    );
  }

  function renderAllPanels() {
    renderHomePanel(document.querySelector('[data-panel="home"]'));
    renderProjectsPanel(document.querySelector('[data-panel="projects"]'));
    renderResumePanel(document.querySelector('[data-panel="resume"]'));
    renderGlobalPanel(document.querySelector('[data-panel="global"]'));
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === tab);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.hidden = panel.dataset.panel !== tab;
    });
  }

  async function loadContent() {
    const res = await fetch("/api/content", { credentials: "same-origin" });
    if (!res.ok) throw new Error("Failed to load content");
    const data = await res.json();
    state.content = data.content;
    state.source = data.source || "default";
    state.updatedAt = data.updatedAt || null;
    markDirty(false);
    updateStatusPill();
    renderAllPanels();
    syncModeSwitchUI();
  }

  async function publishChanges() {
    if (!state.content) return;
    els.publishBtn.disabled = true;
    els.publishBtn.textContent = "Publishing…";
    try {
      const res = await fetch("/api/content", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: state.content }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          showLogin();
          showToast("Session expired — please sign in again.", true);
          return;
        }
        throw new Error(data.error || "Publish failed");
      }
      state.source = "kv";
      state.updatedAt = data.updatedAt;
      markDirty(false);
      updateStatusPill();
      showToast("Published live to cuthriell.com.");
    } catch (err) {
      showToast(err.message || "Publish failed", true);
    } finally {
      els.publishBtn.disabled = false;
      els.publishBtn.textContent = "Publish Changes";
    }
  }

  async function resetToDefault() {
    if (!confirm("Reset live copy back to the git default (site/content.json)?")) {
      return;
    }
    try {
      const res = await fetch("/api/content", {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Reset failed");
      state.content = data.content;
      state.source = "default";
      state.updatedAt = null;
      markDirty(false);
      updateStatusPill();
      renderAllPanels();
      syncModeSwitchUI();
      showToast("Reverted to git default copy.");
    } catch (err) {
      showToast(err.message || "Reset failed", true);
    }
  }

  function exportJson() {
    if (!state.content) return;
    const blob = new Blob([JSON.stringify(state.content, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "content.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Downloaded content.json");
  }

  function showLogin(info = {}) {
    els.loginGate.hidden = false;
    els.editorShell.hidden = true;
    els.statusWrap.hidden = true;
    els.headerActions.hidden = true;

    const warnings = [];
    if (info.configured === false) {
      warnings.push("ADMIN_PASSWORD secret is not set on this Cloudflare Pages project yet.");
    }
    if (info.kvBound === false) {
      warnings.push("CONTENT_KV namespace is not bound to this Cloudflare Pages project yet.");
    }
    if (warnings.length) {
      els.setupBanner.textContent = warnings.join(" ");
      els.setupBanner.hidden = false;
    } else {
      els.setupBanner.hidden = true;
    }
  }

  async function showEditor() {
    els.loginGate.hidden = true;
    els.editorShell.hidden = false;
    els.statusWrap.hidden = false;
    els.headerActions.hidden = false;
    await loadContent();
  }

  async function init() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    if (els.headerModeSwitch) {
      els.headerModeSwitch.querySelectorAll(".mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => setPerfMode(btn.dataset.mode));
      });
    }

    els.publishBtn.addEventListener("click", publishChanges);
    els.resetBtn.addEventListener("click", resetToDefault);
    els.exportBtn.addEventListener("click", exportJson);
    els.logoutBtn.addEventListener("click", async () => {
      await fetch("/api/auth", { method: "DELETE", credentials: "same-origin" });
      showLogin();
      showToast("Signed out.");
    });

    els.loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      els.loginError.hidden = true;
      const password = els.passwordInput.value;
      try {
        const res = await fetch("/api/auth", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const data = await res.json();
        if (!res.ok) {
          els.loginError.textContent = data.error || "Sign in failed.";
          els.loginError.hidden = false;
          return;
        }
        els.passwordInput.value = "";
        await showEditor();
        showToast("Signed in.");
      } catch (err) {
        els.loginError.textContent = err.message || "Network error.";
        els.loginError.hidden = false;
      }
    });

    // Cmd/Ctrl+S shortcut to publish
    window.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (!els.editorShell.hidden) {
          e.preventDefault();
          publishChanges();
        }
      }
    });

    window.addEventListener("beforeunload", (e) => {
      if (state.dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    try {
      const res = await fetch("/api/auth", { credentials: "same-origin" });
      if (!res.ok) throw new Error("API unavailable");
      const info = await res.json();
      state.kvBound = info.kvBound;
      if (info.authenticated) {
        await showEditor();
      } else {
        showLogin(info);
      }
    } catch {
      showLogin({
        configured: false,
        kvBound: false,
      });
      els.setupBanner.textContent =
        "Cloudflare Pages Functions (/api/*) are not running here. Preview locally with `npx wrangler pages dev site --kv CONTENT_KV --binding ADMIN_PASSWORD=test` or open on cuthriell.com.";
      els.setupBanner.hidden = false;
    }
  }

  init();
})();
