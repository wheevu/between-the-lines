const SVG_NS = "http://www.w3.org/2000/svg";

const TAB_LABELS = {
  "ko-vi-scale-clean": ["01", "Scale"],
  "fund-allocation-drift": ["02", "Fund Drift"],
  "modality-unanchored-quote": ["03", "Hedged Quote"],
  "redemption-clause-diff": ["04", "Clause Diff"],
  "cross-script-wire-clustering": ["05", "Wire Lineage"],
  "deduped-passage-ranking": ["06", "Passage Rank"],
};

const DEFAULT_CASE_ID = "fund-allocation-drift";

const state = {
  data: null,
  activeId: DEFAULT_CASE_ID,
  focused: null,
  diffMode: "redline",
};

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function reducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function activeCase() {
  const cases = state.data?.cases || [];
  return cases.find((c) => c.id === state.activeId) || cases[0] || null;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function annotate(text, items, side) {
  let html = esc(text);
  for (const item of items) {
    const safe = esc(item.phrase);
    if (!safe || !html.includes(safe)) continue;
    const isFocused = state.focused !== null && state.focused === item.index;
    const isDimmed = state.focused !== null && state.focused !== item.index;
    const cls = [
      item.cls,
      item.index !== undefined ? "mark-interactive" : "",
      isFocused ? "is-spotlight" : "",
      isDimmed ? "is-dimmed" : "",
    ].filter(Boolean).join(" ");
    const dataIdx = item.index !== undefined ? ` data-flag-idx="${item.index}"` : "";
    const dataSide = side ? ` data-side="${side}"` : "";
    const num = item.num ? `<span class="callout-num">[${item.num}]</span>` : "";
    html = html.replace(safe, `<span class="${cls}"${dataIdx}${dataSide}>${safe}${num}</span>`);
  }
  return html;
}

function renderTabs() {
  const cases = state.data?.cases || [];
  const current = activeCase();
  if (current) state.activeId = current.id;

  const idx = current ? cases.findIndex((c) => c.id === current.id) : 0;
  const counterEl = document.getElementById("case-counter");
  if (counterEl && cases.length) {
    counterEl.textContent = `${String(idx + 1).padStart(2, "0")} / ${String(cases.length).padStart(2, "0")}`;
  }
  const prevBtn = document.getElementById("btn-prev-case");
  const nextBtn = document.getElementById("btn-next-case");
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= cases.length - 1;

  document.getElementById("tabs").innerHTML = cases
    .map((item, i) => {
      const [num, label] = TAB_LABELS[item.id] || [String(i + 1).padStart(2, "0"), item.title];
      const selected = current && item.id === current.id;
      return `<button class="tab-btn" type="button" role="tab" data-case-id="${esc(item.id)}" aria-selected="${selected}">
        <span class="tab-num">${esc(num)}</span>
        <span class="tab-dot ${esc(item.tone)}"></span>
        <span>${esc(label)}</span>
      </button>`;
    })
    .join("");
}

function buildTranslationMarks(item) {
  const pair = item.output.pairs[0];
  if (pair.flags.length === 0) {
    return {
      src: (item.highlights?.source || []).map((p) => ({ phrase: p, cls: "mark-clean", index: 0 })),
      tgt: (item.highlights?.translation || []).map((p) => ({ phrase: p, cls: "mark-clean", index: 0 })),
      bridges: [
        {
          index: 0,
          tone: "clean",
          color: "#2c4e78",
          label: "150,000,000 = 150,000,000 ✓",
          omitted: false,
        },
      ],
    };
  }

  const src = [];
  const tgt = [];
  const bridges = [];

  pair.flags.forEach((flag, idx) => {
    const n = idx + 1;
    if (flag.category === "number") {
      src.push({ phrase: item.highlights?.source?.[1] || flag.source_quote, cls: "mark-alert", num: n, index: idx });
      tgt.push({ phrase: item.highlights?.translation?.[0] || flag.translation_quote, cls: "mark-alert", num: n, index: idx });
      bridges.push({
        index: idx,
        tone: "alert",
        color: "#a32c2c",
        label: "$150M -> 15M (10x)",
        omitted: false,
      });
    } else if (flag.category === "negation") {
      src.push({ phrase: item.highlights?.source?.[0] || flag.source_quote, cls: "mark-alert", num: n, index: idx });
      bridges.push({
        index: idx,
        tone: "alert",
        color: "#a32c2c",
        label: "did not -> ∅",
        omitted: true,
      });
    } else if (flag.category === "legal_state_shift") {
      src.push({ phrase: item.highlights?.source?.[2] || flag.source_quote, cls: "mark-alert", num: n, index: idx });
      tgt.push({ phrase: item.highlights?.translation?.[1] || flag.translation_quote, cls: "mark-alert", num: n, index: idx });
      bridges.push({
        index: idx,
        tone: "alert",
        color: "#a32c2c",
        label: "investigation -> ruling",
        omitted: false,
      });
    } else if (flag.category === "modality_shift") {
      src.push({ phrase: item.highlights?.source?.[0] || flag.source_quote, cls: "mark-ochre", num: n, index: idx });
      tgt.push({ phrase: item.highlights?.translation?.[0] || flag.translation_quote, cls: "mark-ochre", num: n, index: idx });
      bridges.push({
        index: idx,
        tone: "ochre",
        color: "#9a6118",
        label: "uncertain -> asserted",
        omitted: false,
      });
    }
  });

  return { src, tgt, bridges };
}

function renderTranslation(item) {
  const pair = item.output.pairs[0];
  const marks = buildTranslationMarks(item);
  const isClean = pair.flags.length === 0;
  const srcMeta = `${pair.source_modality}${pair.source_legal_state ? ` · ${pair.source_legal_state}` : ""}`;
  const tgtMeta = `${pair.translation_modality}${pair.translation_legal_state ? ` · ${pair.translation_legal_state}` : ""}`;

  const quoteStrip = item.input.translation_quote
    ? `<div class="quote-strip">
        <span>Unanchored quote probe: "${esc(item.input.translation_quote)}"</span>
        <span>0 matches in translation text</span>
      </div>`
    : "";

  return `
    <div class="bridge-layout" id="bridge-layout">
      <div class="proof-band band-src">
        <div class="band-meta"><span>Source (${esc(pair.source_language)})</span><span>${esc(srcMeta)}</span></div>
        <p class="passage-serif">${annotate(item.input.source_text, marks.src, "src")}</p>
      </div>

      <div class="bridge-channel" id="bridge-channel" aria-hidden="true">
        <svg class="bridge-svg" id="bridge-svg"></svg>
      </div>

      <div class="proof-band band-tgt${isClean ? " is-clean" : ""}">
        <div class="band-meta"><span>Translation (${esc(pair.target_language)})</span><span>${esc(tgtMeta)}</span></div>
        <p class="passage-serif">${annotate(item.input.translation_text, marks.tgt, "tgt")}</p>
      </div>
      ${quoteStrip}
    </div>
  `;
}

// Measure real DOM span anchors and draw curved cubic Bezier proofreader threads across the channel.
function drawDriftBridges(item, animate = false) {
  const channel = document.getElementById("bridge-channel");
  const svg = document.getElementById("bridge-svg");
  const layout = document.getElementById("bridge-layout");
  if (!channel || !svg || !layout) return;

  svg.replaceChildren();
  channel.querySelectorAll(".bridge-tag, .bridge-tag-dock").forEach((el) => el.remove());

  const { bridges } = buildTranslationMarks(item);
  const chRect = channel.getBoundingClientRect();
  if (chRect.width === 0 || chRect.height === 0) return;

  const compact = chRect.width < 520;
  channel.classList.toggle("is-compact", compact);
  svg.setAttribute("viewBox", `0 0 ${chRect.width.toFixed(1)} ${chRect.height.toFixed(1)}`);

  const placements = [];

  bridges.forEach((b, order) => {
    const srcEl = layout.querySelector(`[data-side="src"][data-flag-idx="${b.index}"]`);
    const tgtEl = layout.querySelector(`[data-side="tgt"][data-flag-idx="${b.index}"]`);
    if (!srcEl) return;

    const sr = srcEl.getBoundingClientRect();
    const x1 = sr.left + sr.width / 2 - chRect.left;
    const y1 = 0;

    const isFocused = state.focused !== null && state.focused === b.index;
    const isDimmed = state.focused !== null && state.focused !== b.index;
    const opacity = isDimmed ? 0.16 : isFocused ? 1 : 0.86;
    const strokeW = isFocused ? 2.6 : 1.85;

    let x2 = x1;
    let y2 = chRect.height;
    let d;

    if (b.omitted || !tgtEl) {
      y2 = chRect.height * 0.62;
      x2 = Math.max(76, Math.min(chRect.width - 76, x1));
      d = `M ${x1.toFixed(1)} ${y1} C ${x1.toFixed(1)} ${(y2 * 0.55).toFixed(1)}, ${x2.toFixed(1)} ${(y2 * 0.72).toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    } else {
      const tr = tgtEl.getBoundingClientRect();
      x2 = tr.left + tr.width / 2 - chRect.left;
      const cy1 = chRect.height * 0.48;
      const cy2 = chRect.height * 0.52;
      d = `M ${x1.toFixed(1)} ${y1} C ${x1.toFixed(1)} ${cy1.toFixed(1)}, ${x2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    }

    const path = svgEl("path", {
      d,
      class: "bridge-path",
      stroke: b.color,
      "stroke-width": strokeW,
      "stroke-opacity": opacity,
      "stroke-dasharray": b.omitted ? "5 4" : "",
      "data-flag-idx": b.index,
    });

    svg.append(path);

    if (animate && !reducedMotion() && !b.omitted) {
      const len = path.getTotalLength();
      path.style.strokeDasharray = String(len);
      path.style.strokeDashoffset = String(len);
      path.classList.add("is-drawing");
      window.setTimeout(() => {
        if (path.isConnected) path.style.strokeDashoffset = "0";
      }, 90 + order * 165);
      window.setTimeout(() => {
        path.classList.remove("is-drawing");
        path.style.removeProperty("stroke-dasharray");
        path.style.removeProperty("stroke-dashoffset");
      }, 960 + order * 165);
    }

    svg.append(svgEl("circle", {
      cx: x1.toFixed(1),
      cy: "2",
      r: isFocused ? "4.2" : "3.4",
      fill: b.color,
      opacity,
      class: "bridge-node",
    }));

    if (b.omitted || !tgtEl) {
      svg.append(svgEl("circle", {
        cx: x2.toFixed(1),
        cy: y2.toFixed(1),
        r: "5",
        fill: "#ffffff",
        stroke: b.color,
        "stroke-width": "1.8",
        opacity,
      }));
    } else {
      svg.append(svgEl("circle", {
        cx: x2.toFixed(1),
        cy: (chRect.height - 2).toFixed(1),
        r: isFocused ? "4.2" : "3.4",
        fill: b.color,
        opacity,
        class: "bridge-node",
      }));
    }

    // Place labels along the actual curve; wide diagonal bridges anchor toward the open target side.
    const spanDx = Math.abs(x2 - x1);
    const pt = b.omitted || !tgtEl
      ? { x: x2, y: y2 + 17 }
      : path.getPointAtLength(path.getTotalLength() * (spanDx > 240 ? 0.72 : 0.48));
    placements.push({ b, midX: pt.x, midY: pt.y, isFocused, isDimmed });
  });

  // Sort left-to-right and gently separate horizontally close callouts.
  placements.sort((a, c) => a.midX - c.midX);
  if (compact) {
    const dock = document.createElement("div");
    dock.className = "bridge-tag-dock";
    placements.forEach((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `bridge-tag is-docked tone-${p.b.tone}${p.isFocused ? " is-focused" : ""}${p.isDimmed ? " is-dimmed" : ""}`;
      btn.dataset.flagIdx = String(p.b.index);
      btn.textContent = p.b.label;
      dock.append(btn);
    });
    channel.append(dock);
    return;
  }

  let lastX = -999;
  let lastY = 0;
  placements.forEach((p) => {
    let x = Math.max(84, Math.min(chRect.width - 84, p.midX));
    let y = Math.max(18, Math.min(chRect.height - 16, p.midY));
    if (Math.abs(x - lastX) < 164 && Math.abs(y - lastY) < 28) {
      y = y <= chRect.height * 0.5 ? Math.min(chRect.height - 16, y + 28) : Math.max(18, y - 28);
    }
    lastX = x;
    lastY = y;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `bridge-tag tone-${p.b.tone}${p.isFocused ? " is-focused" : ""}${p.isDimmed ? " is-dimmed" : ""}`;
    btn.dataset.flagIdx = String(p.b.index);
    btn.style.left = `${x.toFixed(1)}px`;
    btn.style.top = `${y.toFixed(1)}px`;
    btn.textContent = p.b.label;
    channel.append(btn);
  });
}

function renderDiff(item) {
  const out = item.output;
  const spotCls = (idx) => {
    if (state.focused === null) return "";
    return state.focused === idx ? " is-spotlight" : " is-dimmed";
  };

  const redline =
    `Investors may <span class="mark-del mark-interactive${spotCls(2)}" data-flag-idx="2">not</span> ` +
    `redeem shares <span class="mark-del mark-interactive${spotCls(1)}" data-flag-idx="1">before March 15, 2026</span> ` +
    `<span class="mark-add mark-interactive${spotCls(1)}" data-flag-idx="1">after April 1, 2026</span>. ` +
    `The minimum commitment is <span class="mark-del mark-interactive${spotCls(0)}" data-flag-idx="0">$250,000</span> ` +
    `<span class="mark-add mark-interactive${spotCls(0)}" data-flag-idx="0">$500,000</span>, and the fee waiver ` +
    `<span class="mark-del mark-interactive${spotCls(3)}" data-flag-idx="3">remains under review</span> ` +
    `<span class="mark-add mark-interactive${spotCls(3)}" data-flag-idx="3">is approved</span>.`;

  const beforeMarked = annotate(item.input.before_text, [
    { phrase: "not", cls: "mark-del", num: 3, index: 2 },
    { phrase: "March 15, 2026", cls: "mark-del", num: 2, index: 1 },
    { phrase: "$250,000", cls: "mark-del", num: 1, index: 0 },
    { phrase: "remains under review", cls: "mark-del", num: 4, index: 3 },
  ]);
  const afterMarked = annotate(item.input.after_text, [
    { phrase: "April 1, 2026", cls: "mark-add", num: 2, index: 1 },
    { phrase: "$500,000", cls: "mark-add", num: 1, index: 0 },
    { phrase: "approved", cls: "mark-add", num: 4, index: 3 },
  ]);

  const body = state.diffMode === "redline"
    ? `<div class="proof-band band-src">
        <div class="band-meta"><span>Combined redline</span><span>removed · added</span></div>
        <p class="passage-serif">${redline}</p>
      </div>`
    : `<div class="diff-stack">
        <div class="proof-band band-src">
          <div class="band-meta"><span>Version 1</span><span>sha256 ${esc(out.before_sha256.slice(0, 10))}</span></div>
          <p class="passage-serif">${beforeMarked}</p>
        </div>
        <div class="proof-band band-tgt is-clean">
          <div class="band-meta"><span>Version 2</span><span>sha256 ${esc(out.after_sha256.slice(0, 10))}</span></div>
          <p class="passage-serif">${afterMarked}</p>
        </div>
      </div>`;

  return `
    <div class="diff-bar">
      <div class="mode-switch">
        <button class="mode-btn" type="button" data-diff-mode="redline" aria-pressed="${state.diffMode === "redline"}">Redline</button>
        <button class="mode-btn" type="button" data-diff-mode="paired" aria-pressed="${state.diffMode === "paired"}">Paired</button>
      </div>
      <span class="sha-line">${esc(out.before_sha256.slice(0, 8))} -> ${esc(out.after_sha256.slice(0, 8))}</span>
    </div>
    ${body}
  `;
}

function renderLineage(item) {
  const out = item.output;
  const wires = item.input.items
    .map((w, i) => {
      const shared = i < 3;
      return `<div class="wire-card ${shared ? "is-shared" : "is-indep"}" data-wire-idx="${i}">
        <div class="card-head"><strong>${esc(w.publisher)}</strong><span>${esc(w.credited_origin)}</span></div>
        <p class="card-excerpt">${esc(w.excerpt)}</p>
      </div>`;
    })
    .join("");

  const clusters = out.clusters
    .map((cl, ci) => `<div class="cluster-card ${cl.member_ids.length > 1 ? "is-shared" : ""}" data-cluster-idx="${ci}">
      <div class="card-head">
        <strong>${esc(cl.canonical_origin)}</strong>
        <span>${cl.member_ids.length} source${cl.member_ids.length === 1 ? "" : "s"} · ${esc(cl.basis)}</span>
      </div>
      <div class="card-head" style="margin:0;">
        <span>${esc(cl.languages.join(" · "))}</span>
        <span>${esc(cl.origins_seen.join(" / "))}</span>
      </div>
    </div>`)
    .join("");

  return `
    <div class="lineage-flow" id="lineage-flow">
      <div class="lineage-col">${wires}</div>
      <div class="lineage-svg-wrap"><svg class="lineage-svg" id="lineage-svg"></svg></div>
      <div class="lineage-col">${clusters}</div>
    </div>
  `;
}

function drawLineageFlow(animate = false) {
  const flow = document.getElementById("lineage-flow");
  const svg = document.getElementById("lineage-svg");
  if (!flow || !svg) return;
  const svgRect = svg.getBoundingClientRect();
  if (svgRect.width === 0 || svgRect.height === 0) return;

  svg.replaceChildren();
  svg.setAttribute("viewBox", `0 0 ${svgRect.width.toFixed(1)} ${svgRect.height.toFixed(1)}`);

  const wireCards = [...flow.querySelectorAll("[data-wire-idx]")];
  const clusterCards = [...flow.querySelectorAll("[data-cluster-idx]")];
  if (wireCards.length < 4 || clusterCards.length < 2) return;

  const yOf = (el) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2 - svgRect.top;
  };

  const w = svgRect.width;
  const targetWmoY = yOf(clusterCards[0]);
  const targetIndepY = yOf(clusterCards[1]);

  wireCards.forEach((el, i) => {
    const sy = yOf(el);
    const ty = i < 3 ? targetWmoY : targetIndepY;
    const color = i < 3 ? "#2c4e78" : "#767e89";
    const d = `M 0 ${sy.toFixed(1)} C ${(w * 0.55).toFixed(1)} ${sy.toFixed(1)}, ${(w * 0.45).toFixed(1)} ${ty.toFixed(1)}, ${w.toFixed(1)} ${ty.toFixed(1)}`;
    const path = svgEl("path", {
      d,
      class: "lineage-path",
      stroke: color,
      "stroke-opacity": i < 3 ? "0.78" : "0.5",
      "stroke-dasharray": i < 3 ? "" : "4 4",
    });
    svg.append(path);
    svg.append(svgEl("circle", { cx: "2", cy: sy.toFixed(1), r: "3.2", fill: color }));
    svg.append(svgEl("circle", { cx: (w - 2).toFixed(1), cy: ty.toFixed(1), r: "3.2", fill: color }));

    if (animate && !reducedMotion() && i < 3) {
      const len = path.getTotalLength();
      path.style.strokeDasharray = String(len);
      path.style.strokeDashoffset = String(len);
      path.classList.add("is-drawing");
      window.setTimeout(() => { if (path.isConnected) path.style.strokeDashoffset = "0"; }, 100 + i * 140);
      window.setTimeout(() => {
        path.classList.remove("is-drawing");
        path.style.removeProperty("stroke-dasharray");
        path.style.removeProperty("stroke-dashoffset");
      }, 720 + i * 90);
    }
  });
}

function renderRanking(item) {
  const out = item.output;
  const maxRel = Math.max(...out.excerpts.map((e) => e.relevance), 1);

  const ranked = out.excerpts
    .map((ex, i) => {
      const pct = Math.max(10, Math.round((ex.relevance / maxRel) * 100));
      return `<div class="doc-card ${i === 0 ? "is-top" : ""}">
        <div class="card-head">
          <strong>#${i + 1} ${esc(ex.title)} (${esc(ex.publisher)})</strong>
          <span>chars ${ex.char_start}-${ex.char_end} · ${esc(ex.scoring_method)}</span>
        </div>
        <div class="offset-meter">
          <div class="offset-track"><div class="offset-fill" style="width:${pct}%"></div></div>
          <span class="offset-score">${ex.relevance.toFixed(2)}</span>
        </div>
        <p class="card-excerpt">${esc(ex.excerpt)}</p>
      </div>`;
    })
    .join("");

  const mirror = item.input.documents[1];
  return `
    <div class="rank-stack">
      <div class="claim-plate">
        <div class="band-meta"><span>Claim</span><span>${out.documents_processed} docs -> ${out.excerpts.length} excerpts</span></div>
        <p class="passage-serif" style="font-size:19px;">${esc(out.claim)}</p>
      </div>
      ${ranked}
      <div class="doc-card is-deduped">
        <div class="card-head">
          <strong>${esc(mirror.title)} (${esc(mirror.publisher)})</strong>
          <span class="dup-stamp">DUPLICATE SKIPPED</span>
        </div>
        <p class="card-excerpt">${esc(mirror.text)}</p>
      </div>
    </div>
  `;
}

function microProofHtml(flag) {
  if (flag.category === "number" && flag.details?.missing?.length && flag.details?.added?.length) {
    const a = Number(flag.details.missing[0]);
    const b = Number(flag.details.added[0]);
    const max = Math.max(a, b, 1);
    return `<div class="micro-proof scale-compare">
      <div class="scale-row"><span>SRC</span><div class="scale-bar-bg"><div class="scale-bar-fg src" style="width:${Math.round((a / max) * 100)}%"></div></div><span>${a.toLocaleString()}</span></div>
      <div class="scale-row"><span>TGT</span><div class="scale-bar-bg"><div class="scale-bar-fg tgt" style="width:${Math.max(4, Math.round((b / max) * 100))}%"></div></div><span>${b.toLocaleString()}</span></div>
    </div>`;
  }
  if (flag.category === "negation") {
    return `<div class="micro-proof ladder-steps">
      <span class="ladder-chip is-src">did not (negative)</span>
      <span>&rarr;</span>
      <span class="ladder-chip is-tgt">omitted (affirmative)</span>
    </div>`;
  }
  if (flag.category === "legal_state_shift") {
    return `<div class="micro-proof ladder-steps">
      <span class="ladder-chip">allegation</span>
      <span>&rarr;</span>
      <span class="ladder-chip is-src">investigation</span>
      <span>&rarr;</span>
      <span class="ladder-chip is-tgt">ruling</span>
    </div>`;
  }
  if (flag.category === "modality_shift") {
    return `<div class="micro-proof ladder-steps">
      <span class="ladder-chip is-src">uncertain (may)</span>
      <span>&rarr;</span>
      <span class="ladder-chip is-ochre">asserted</span>
    </div>`;
  }
  return `<div class="micro-proof">${esc(flag.source_quote ?? "null")} &rarr; ${esc(flag.translation_quote ?? "null")}</div>`;
}

function renderTickets(item) {
  const verdict = document.getElementById("verdict");
  verdict.textContent = `${item.badge} · ${item.tool}`;
  verdict.className = `verdict-pill ${item.tone === "alert" ? "alert" : ""}`;

  const notesEl = document.getElementById("notes");
  if (item.tool === "check_translation") {
    const pair = item.output.pairs[0];
    if (pair.flags.length === 0) {
      notesEl.innerHTML = `<div class="ticket-card clean">
        <div class="ticket-head"><span>EXACT SCALE EQUIVALENCE</span><span class="ticket-conf">0 flags</span></div>
        <p class="ticket-body">Korean (억/만) and Vietnamese (triệu) normalize to identical decimal arrays.</p>
        <div class="micro-proof scale-compare">
          <div class="scale-row"><span>KO</span><div class="scale-bar-bg"><div class="scale-bar-fg eq" style="width:100%"></div></div><span>150,000,000</span></div>
          <div class="scale-row"><span>VI</span><div class="scale-bar-bg"><div class="scale-bar-fg eq" style="width:100%"></div></div><span>150,000,000</span></div>
        </div>
      </div>`;
      return;
    }

    notesEl.innerHTML = pair.flags
      .map((f, idx) => {
        const tone = f.category === "modality_shift" ? "ochre" : "";
        const dimmed = state.focused !== null && state.focused !== idx ? " is-dimmed" : "";
        return `<button class="ticket-card ${tone}${dimmed}" type="button" data-flag-idx="${idx}" aria-pressed="${state.focused === idx}">
          <div class="ticket-head"><span>[${idx + 1}] ${esc(f.category.replaceAll("_", " "))}</span><span class="ticket-conf">${esc(f.confidence)}</span></div>
          <p class="ticket-body">${esc(f.explanation)}</p>
          ${microProofHtml(f)}
        </button>`;
      })
      .join("");
    return;
  }

  if (item.tool === "diff_editions") {
    notesEl.innerHTML = item.output.changes
      .map((ch, idx) => {
        const dimmed = state.focused !== null && state.focused !== idx ? " is-dimmed" : "";
        return `<button class="ticket-card${dimmed}" type="button" data-flag-idx="${idx}" aria-pressed="${state.focused === idx}">
          <div class="ticket-head"><span>[${idx + 1}] ${esc(ch.category)}</span></div>
          <div class="micro-proof" style="margin-top:0;padding-top:0;border-top:0;">- ${esc(ch.removed.join(", ") || "none")}<br>+ ${esc(ch.added.join(", ") || "none")}</div>
        </button>`;
      })
      .join("");
    return;
  }

  if (item.tool === "cluster_origins") {
    const out = item.output;
    notesEl.innerHTML = `<div class="ticket-card clean">
      <div class="ticket-head"><span>SYNDICATION COLLAPSED</span><span class="ticket-conf">${out.syndication_collapsed} merged</span></div>
      <p class="ticket-body">Reuters, 연합뉴스, and TTXVN resolve via multilingual aliases to 1 canonical WMO origin, leaving 2 independent lineages.</p>
    </div>`;
    return;
  }

  const out = item.output;
  notesEl.innerHTML = `<div class="ticket-card clean">
    <div class="ticket-head"><span>CANDIDATE PACKET</span><span class="ticket-conf">offset-grounded</span></div>
    <p class="ticket-body">Mirrored addendum removed before scoring; emitted ${out.excerpts.length} excerpts with exact character offsets.</p>
  </div>`;
}

function triggerScan(isClean) {
  const stage = document.getElementById("stage");
  if (!stage || reducedMotion()) return;
  stage.classList.remove("is-scanning", "is-clean");
  void stage.offsetWidth;
  if (isClean) stage.classList.add("is-clean");
  stage.classList.add("is-scanning");
}

function renderActive({ animate = false } = {}) {
  const item = activeCase();
  if (!item) return;

  document.getElementById("case-heading").textContent = item.title;
  const stage = document.getElementById("stage");

  if (item.tool === "check_translation") stage.innerHTML = renderTranslation(item);
  else if (item.tool === "diff_editions") stage.innerHTML = renderDiff(item);
  else if (item.tool === "cluster_origins") stage.innerHTML = renderLineage(item);
  else stage.innerHTML = renderRanking(item);

  renderTickets(item);
  document.getElementById("cli-command").textContent = `$ ${item.command}`;
  document.getElementById("json-output").textContent = JSON.stringify(item.output, null, 2);

  if (animate) triggerScan(item.tone === "clean");

  requestAnimationFrame(() => {
    if (item.tool === "check_translation") drawDriftBridges(item, animate);
    else if (item.tool === "cluster_origins") drawLineageFlow(animate);
  });
}

function selectCase(id) {
  state.activeId = id;
  state.focused = null;
  window.history.replaceState(null, "", `#case=${encodeURIComponent(id)}`);
  renderTabs();
  renderActive({ animate: true });
}

function step(delta) {
  const cases = state.data?.cases || [];
  const current = activeCase();
  if (!current) return;
  const idx = cases.findIndex((c) => c.id === current.id);
  if (cases[idx + delta]) selectCase(cases[idx + delta].id);
}

function toggleFocus(idx) {
  state.focused = state.focused === idx ? null : idx;
  renderActive({ animate: false });
}

function wireEvents() {
  document.getElementById("tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-btn");
    if (btn?.dataset.caseId) selectCase(btn.dataset.caseId);
  });

  document.getElementById("btn-prev-case")?.addEventListener("click", () => step(-1));
  document.getElementById("btn-next-case")?.addEventListener("click", () => step(1));

  document.getElementById("rescan-btn")?.addEventListener("click", () => {
    state.focused = null;
    renderActive({ animate: true });
  });

  document.getElementById("notes").addEventListener("click", (e) => {
    const card = e.target.closest(".ticket-card[data-flag-idx]");
    if (!card) return;
    toggleFocus(Number(card.dataset.flagIdx));
  });

  document.getElementById("stage").addEventListener("click", (e) => {
    const modeBtn = e.target.closest(".mode-btn[data-diff-mode]");
    if (modeBtn) {
      state.diffMode = modeBtn.dataset.diffMode;
      renderActive({ animate: false });
      return;
    }
    const target = e.target.closest("[data-flag-idx]");
    if (target) {
      toggleFocus(Number(target.dataset.flagIdx));
    }
  });

  const copyBtn = document.getElementById("copy-cli-btn");
  if (copyBtn) {
    copyBtn.addEventListener("click", () => {
      const item = activeCase();
      if (!item) return;
      navigator.clipboard?.writeText(item.command).then(() => {
        copyBtn.textContent = "Copied";
        setTimeout(() => { copyBtn.textContent = "Copy CLI"; }, 1400);
      }).catch(() => {});
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
    else if (e.key === "Escape" && state.focused !== null) {
      state.focused = null;
      renderActive({ animate: false });
    }
  });

  let resizeRaf = 0;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      const item = activeCase();
      if (!item) return;
      if (item.tool === "check_translation") drawDriftBridges(item, false);
      else if (item.tool === "cluster_origins") drawLineageFlow(false);
    });
  });

  document.fonts?.ready.then(() => {
    const item = activeCase();
    if (!item) return;
    if (item.tool === "check_translation") drawDriftBridges(item, false);
    else if (item.tool === "cluster_origins") drawLineageFlow(false);
  });
}

async function init() {
  const resp = await fetch("./data/cases.json");
  if (!resp.ok) {
    document.getElementById("case-heading").textContent = "Failed to load cases.";
    return;
  }
  state.data = await resp.json();
  const match = window.location.hash.match(/case=([^&]+)/);
  if (match) state.activeId = decodeURIComponent(match[1]);
  renderTabs();
  renderActive({ animate: true });
  wireEvents();
}

init();
