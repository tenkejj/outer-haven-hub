/* Outer Haven Hub — renderowanie kart z /api/dashboard + akcje dotykowe.
   Frontend zna wyłącznie kontrakt z base.py (metryki / chart / actions).

   Strony: HUB | DNS | NET | DISK | SYS | SVC | MEDIA
   (#hub … #media). Collector `services` omija siatkę HUB. */

const POLL_MS = 5000;
/* Status na karcie (krótko) vs badge w topbarze (MGS-owo, bez 0x…). */
const STATUS_CODE = { ok: "OK", warning: "WARN", error: "ERR" };
const STATUS_LABEL = { ok: "ONLINE", warning: "CAUTION", error: "ALERT" };
const CHART_MAX_POINTS = 48;
const PAGES = ["hub", "dns", "net", "disk", "sys", "svc", "media"];
/* HUB Command tower: tylko CPU/RAM jako grube metry — TEMP zostaje na SYS. */
const HUB_SYSTEM_LABELS = new Set(["CPU", "RAM"]);
const SYS_EXTRA_LABELS = new Set(["CPU", "RAM", "TEMP", "LOAD", "SWAP", "THRTL"]);
const NET_LAN_LABELS = new Set(["IFACE", "NET IN", "NET OUT"]);
/* Hero tower: preferowana metryka „główna” (czytelność z dystansu). */
const HERO_PRIMARY_LABELS = ["BLOCKED", "BLOCK"];

const grid = document.getElementById("dashboard-grid");
const dnsGrid = document.getElementById("dns-grid");
const netGrid = document.getElementById("net-grid");
const diskGrid = document.getElementById("disk-grid");
const sysGrid = document.getElementById("sys-grid");
const svcGrid = document.getElementById("svc-grid");
const mediaGrid = document.getElementById("media-grid");
const dnsMeta = document.getElementById("dns-meta");
const netMeta = document.getElementById("net-meta");
const diskMeta = document.getElementById("disk-meta");
const sysMeta = document.getElementById("sys-meta");
const svcMeta = document.getElementById("svc-meta");
const mediaMeta = document.getElementById("media-meta");
const pageNav = document.getElementById("page-nav");
const footPageEl = document.getElementById("foot-page");
const overallEl = document.getElementById("overall");
const clockTimeEl = document.getElementById("clock-time");
const clockDateEl = document.getElementById("clock-date");
const toastEl = document.getElementById("toast");
const footUptimeEl = document.getElementById("foot-uptime");
const footModeEl = document.getElementById("foot-mode");

let toastTimer = 0;
let actionBusy = false;
/** Ostatni payload dashboardu — przełączanie stron bez czekania na poll. */
let lastDashboard = null;
let currentPage = "hub";

/* ---------- kiosk viewport scale ----------
   Layout żyje w stałym canvasie 1024×600 (gęsty HUD). Skalujemy non-uniform
   do okna: scale(innerW/1024, innerH/600) — wypełnia ekran bez letterboxingu.
   Transform jest tylko wizualny; metryki/wykresy liczą w px design size.
   Czarny pasek poza Chromium (X / --window-size) — patrz DEPLOY.md. */

const DESIGN_W = 1024;
const DESIGN_H = 600;

function scaleKioskViewport() {
  const shell = document.querySelector(".shell");
  if (!shell) return;
  const sx = Math.max(0.01, window.innerWidth / DESIGN_W);
  const sy = Math.max(0.01, window.innerHeight / DESIGN_H);
  shell.style.transform = `scale(${sx}, ${sy})`;
}

scaleKioskViewport();
window.addEventListener("resize", scaleKioskViewport);
window.addEventListener("orientationchange", scaleKioskViewport);

/* ---------- zegar ---------- */

function tickClock() {
  const now = new Date();
  const time = now.toLocaleTimeString("pl-PL", { hour12: false });
  clockTimeEl.innerHTML = formatDigitsHtml(time);
  clockDateEl.textContent = now.toLocaleDateString("pl-PL", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/* ---------- helpers ---------- */

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** B612 mono: `.` / `:` zajmują pełną szerokość glifu — zwężamy w readoucie. */
function formatDigitsHtml(value) {
  return esc(value).replace(/([.:])/g, '<span class="digit-punct">$1</span>');
}

function showToast(message, kind = "ok") {
  toastEl.hidden = false;
  toastEl.dataset.kind = kind === "ok" ? "" : kind;
  toastEl.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 4800);
}

/** Stan blokowania Pi-hole z metryki BLOCK — do podświetlenia przycisków.
    API pokazuje pozostały czas („OFF 14M”), nie preset 5/15 — więc aktywny
    OFF bierzemy z ostatniej udanej akcji (sessionStorage), a gdy go brak —
    podświetlamy oba OFF. */
function piholeBlockMode(collector) {
  const m = (collector.metrics || []).find(
    (x) => x.type === "status" && String(x.label).toUpperCase() === "BLOCK",
  );
  if (!m) return { on: true };
  const v = String(m.value || "").toUpperCase();
  if (v === "ON" || v.startsWith("ON ")) {
    try { sessionStorage.removeItem("oh-pihole-off"); } catch (_) { /* ignore */ }
    return { on: true };
  }
  let off = "any";
  try {
    const saved = sessionStorage.getItem("oh-pihole-off");
    if (saved === "5" || saved === "15") off = saved;
  } catch (_) { /* ignore */ }
  return { on: false, off };
}

/* ---------- metryki ---------- */

function renderMetric(metric) {
  const type = metric.type || "text";
  const state = metric.state || "";
  const label = esc(metric.label);
  const value = esc(metric.value);

  if (type === "number" || type === "percent") {
    // Jednostkę (% ° k GB…) oddzielamy. Niewidoczny „pad” z lewej równoważy
    // optycznie suffix z prawej — cyfra siedzi idealnie pod etykietą.
    let shown = type === "percent" ? `${value}%` : String(metric.value ?? "");
    const unitMatch = String(shown).match(/^(-?[\d.,]+)(.*)$/);
    const num = unitMatch ? unitMatch[1] : shown;
    const unit = unitMatch ? unitMatch[2] : "";
    const padHtml = unit
      ? `<span class="metric-pad" aria-hidden="true">${esc(unit)}</span>`
      : "";
    const unitHtml = unit
      ? `<span class="metric-unit">${esc(unit)}</span>`
      : "";
    return `<div class="metric metric--number" data-state="${esc(state)}">
      <span class="metric-label">${label}</span>
      <span class="metric-value">${padHtml}<span class="metric-num">${esc(num)}</span>${unitHtml}</span>
    </div>`;
  }

  if (type === "bar") {
    const pct = Math.max(0, Math.min(100, Number(metric.value) || 0));
    return `<div class="metric metric--bar" data-state="${esc(state)}">
      <div class="bar-meta">
        <span class="metric-label">${label}</span>
        <span class="metric-value">${pct}%</span>
      </div>
      <div class="bar-track"><div class="bar-fill" data-state="${esc(state)}" style="width:${pct}%"></div></div>
    </div>`;
  }

  /* Gruby pasek Command tower — number/"34%" → meter (bez zmiany API). */
  if (type === "meter") {
    const pct = parsePercentValue(metric.value);
    // 9 kresek = podział 10% — SCADA ticks, nie gradient.
    const ticks = Array.from({ length: 9 }, () => "<span></span>").join("");
    return `<div class="metric metric--meter" data-state="${esc(state)}">
      <div class="meter-meta">
        <span class="metric-label">${label}</span>
        <span class="metric-value"><span class="meter-num">${pct}</span><span class="meter-unit">%</span></span>
      </div>
      <div class="meter-track">
        <div class="meter-fill" data-state="${esc(state)}" style="width:${pct}%"></div>
        <div class="meter-ticks" aria-hidden="true">${ticks}</div>
      </div>
      <div class="meter-scale" aria-hidden="true"><span>0</span><span>50</span><span>100</span></div>
    </div>`;
  }

  if (type === "status") {
    return `<div class="metric metric--status" data-state="${esc(state)}">
      <span class="mark" data-state="${esc(state || "muted")}"></span>
      <span class="metric-label">${label}</span>
      <span class="metric-value">${value}</span>
    </div>`;
  }

  return `<div class="metric metric--text" data-state="${esc(state)}">
    <span class="metric-label">${label}</span>
    <span class="metric-value">${value}</span>
  </div>`;
}

/** Wyciąga 0–100 z value typu "34%" / 34 / "34" — bez zmian w collectorze. */
function parsePercentValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, Math.round(value)));
  }
  const m = String(value ?? "").match(/-?[\d.]+/);
  if (!m) return 0;
  return Math.max(0, Math.min(100, Math.round(Number(m[0]))));
}

/**
 * Główna liczba karty hero (Command tower): preferuj etykietę BLOCKED,
 * inaczej pierwszą number/percent. Reszta metryk idzie na stronę DNS.
 */
function pickHeroPrimary(metrics) {
  const nums = (metrics || []).filter((m) => m.type === "number" || m.type === "percent");
  if (!nums.length) return null;
  for (const want of HERO_PRIMARY_LABELS) {
    const hit = nums.find((m) => String(m.label || "").toUpperCase() === want);
    if (hit) return hit;
  }
  return nums[0];
}

/** Hero Pi-hole: status BLOCK — LED + jedno słowo (BLOCKING / PAUSED). */
function renderBlockPlate(metric) {
  const state = metric.state || "ok";
  const raw = String(metric.value || "—").toUpperCase();
  let word = "BLOCKING";
  let timer = "";
  if (raw === "ON" || raw.startsWith("ON ")) {
    word = "BLOCKING";
  } else {
    word = "PAUSED";
    const m = raw.match(/(\d+)\s*M/);
    if (m) timer = `${m[1]}M`;
    else if (raw.includes("OFF")) timer = "—";
  }
  const timerHtml = timer
    ? `<span class="block-led-timer">${esc(timer)}</span>`
    : "";
  return `<div class="block-led" data-state="${esc(state)}">
    <span class="block-led-dot" aria-hidden="true"></span>
    <span class="block-led-word">${esc(word)}</span>
    ${timerHtml}
  </div>`;
}

/* ---------- wykres ---------- */

/** Średnia w kubełkach — 144 punkty Pi-hole → czytelne ~48. */
function downsample(points, maxPoints) {
  const src = (points || []).map(Number).filter(Number.isFinite);
  if (src.length <= maxPoints) return src;
  const out = [];
  const bucket = src.length / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor(i * bucket);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucket));
    let sum = 0;
    for (let j = start; j < end && j < src.length; j++) sum += src[j];
    out.push(sum / (end - start));
  }
  return out;
}

function seriesRole(s) {
  if (s.role === "accent" || s.role === "warn") return s.role;
  return "muted";
}

function chartLegend(series) {
  return series.map((s) => {
    const role = seriesRole(s);
    return `<div class="chart-legend-row lg-${role}">
      <span class="lg-swatch"></span>
      <span class="lg-name">${esc(s.label || role)}</span>
    </div>`;
  }).join("");
}

function chartGuides(width, height, padX, padY) {
  return [0.25, 0.5, 0.75].map((t) => {
    const y = (padY + t * (height - padY * 2)).toFixed(1);
    return `<line class="chart-guide" x1="${padX}" y1="${y}" x2="${width - padX}" y2="${y}" />`;
  }).join("");
}

/** Linie — metryki systemowe (CPU / RAM / temp). */
function renderLinePlot(series, width, height, padX, padY) {
  const allPoints = series.flatMap((s) => s.points);
  const dataMin = Math.min(...allPoints);
  const dataMax = Math.max(...allPoints);
  // Skala z marginesem — nawet płaskie serie (temp 28–31) zajmują wysokość wykresu.
  const span = Math.max(dataMax - dataMin, Math.abs(dataMax) * 0.08, 1);
  const yMin = dataMin - span * 0.12;
  const yMax = dataMax + span * 0.12;
  const yRange = yMax - yMin;
  const len = Math.max(...series.map((s) => s.points.length), 1);

  function xAt(i) {
    return padX + (i / Math.max(len - 1, 1)) * (width - padX * 2);
  }

  function yAt(v) {
    return height - padY - ((Number(v) - yMin) / yRange) * (height - padY * 2);
  }

  function pathFor(points) {
    if (!points.length) return "";
    return points.map((y, i) =>
      `${i === 0 ? "M" : "L"} ${xAt(i).toFixed(1)} ${yAt(y).toFixed(1)}`
    ).join(" ");
  }

  const lines = series.map((s) => {
    const role = seriesRole(s);
    return `<path class="chart-line chart-line-${role}" d="${pathFor(s.points)}" />`;
  }).join("");

  return `${chartGuides(width, height, padX, padY)}${lines}`;
}

/** Słupki warstwowe — Pi-hole: dół = blocked (accent), góra = permitted (muted).
    Seria muted = TOTAL zapytań; permitted = max(0, total − blocked). */
function renderStackedBarPlot(series, width, height, padX, padY) {
  const blocked = series.find((s) => seriesRole(s) === "accent")
    || series.find((s) => seriesRole(s) === "warn");
  const total = series.find((s) => seriesRole(s) === "muted");
  if (!blocked || !total) return "";

  const len = Math.max(blocked.points.length, total.points.length, 1);
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const gap = 1;
  const barW = Math.max(1, (plotW - gap * Math.max(len - 1, 0)) / len);

  let maxTotal = 0;
  for (let i = 0; i < len; i++) {
    const t = Number(total.points[i]) || 0;
    const b = Number(blocked.points[i]) || 0;
    maxTotal = Math.max(maxTotal, t, b);
  }
  const yMax = Math.max(maxTotal * 1.05, 1);

  function hAt(v) {
    return (Math.max(0, Number(v) || 0) / yMax) * plotH;
  }

  const bars = [];
  for (let i = 0; i < len; i++) {
    const rawTotal = Math.max(0, Number(total.points[i]) || 0);
    const rawBlocked = Math.max(0, Number(blocked.points[i]) || 0);
    // Edge case: total < blocked → przytnij blocked, permitted = 0.
    const bVal = Math.min(rawBlocked, rawTotal);
    const pVal = Math.max(0, rawTotal - bVal);
    const x = (padX + i * (barW + gap)).toFixed(2);
    const hB = hAt(bVal);
    const hP = hAt(pVal);
    const yBase = height - padY;
    const yBlocked = (yBase - hB).toFixed(2);
    const yPermitted = (yBase - hB - hP).toFixed(2);
    const w = barW.toFixed(2);

    if (hP > 0.05) {
      bars.push(
        `<rect class="chart-bar chart-bar--muted" x="${x}" y="${yPermitted}" width="${w}" height="${hP.toFixed(2)}" />`,
      );
    }
    if (hB > 0.05) {
      bars.push(
        `<rect class="chart-bar chart-bar--accent" x="${x}" y="${yBlocked}" width="${w}" height="${hB.toFixed(2)}" />`,
      );
    }
  }

  return `${chartGuides(width, height, padX, padY)}${bars.join("")}`;
}

function renderChart(chart, options = {}) {
  const type = chart && chart.type;
  if (!chart || (type !== "line" && type !== "stacked_bar")
      || !Array.isArray(chart.series) || !chart.series.length) {
    return "";
  }

  const wide = Boolean(options.wide);
  const dimmed = Boolean(options.dimmed);
  const compact = Boolean(options.compact);
  const bare = Boolean(options.bare);
  const width = wide ? 520 : 300;
  const height = wide ? 160 : 112;
  const padX = 4;
  // bare/spark: większy padY — linie nie ucinają się na dolnej krawędzi małego panelu
  const padY = bare ? 14 : 7;

  const series = chart.series.map((s) => ({
    ...s,
    points: downsample(s.points, CHART_MAX_POINTS),
  })).filter((s) => s.points.length);

  if (!series.length) return "";

  const plot = type === "stacked_bar"
    ? renderStackedBarPlot(series, width, height, padX, padY)
    : renderLinePlot(series, width, height, padX, padY);

  if (!plot) return "";

  const title = !compact && !bare && chart.title
    ? `<div class="chart-title">${esc(chart.title)}</div>`
    : "";
  const caption = !compact && !bare && chart.caption
    ? `<div class="chart-caption">${esc(chart.caption)}</div>`
    : "";
  const legend = bare
    ? ""
    : `<div class="chart-legend">${chartLegend(series)}</div>`;

  return `<div class="chart-wrap${wide ? " chart-wrap--wide" : ""}${dimmed ? " chart-wrap--dim" : ""}${compact ? " chart-wrap--compact" : ""}${bare ? " chart-wrap--bare" : ""}" aria-hidden="true">
    ${title}
    ${caption}
    ${legend}
    <div class="chart">
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" preserveAspectRatio="none">
        ${plot}
      </svg>
    </div>
  </div>`;
}

/* ---------- akcje ---------- */

function actionButton(action, options = {}) {
  const active = Boolean(options.active);
  const confirmArmed = Boolean(options.confirmArmed);
  const mark = options.mark
    ? `<span class="action-mark" aria-hidden="true"></span>`
    : "";
  const label = confirmArmed ? (action.confirm_label || "CONFIRM") : action.label;
  const style = confirmArmed ? "warn" : (action.style || "default");
  const cls = [
    "action",
    active ? "is-active" : "",
    confirmArmed ? "is-confirm" : "",
    options.compact ? "action--compact" : "",
  ].filter(Boolean).join(" ");
  return `<button type="button"
    class="${cls}"
    data-collector="${esc(options.collectorId)}"
    data-action="${esc(action.id)}"
    data-confirm="${action.confirm ? "1" : "0"}"
    data-style="${esc(style)}">${mark}${esc(label)}</button>`;
}

function splitActions(collector) {
  const actions = collector.actions || [];
  const block = [];
  const util = [];
  const tool = [];
  for (const a of actions) {
    const g = a.group || "tool";
    if (g === "block") block.push(a);
    else if (g === "util") util.push(a);
    else tool.push(a);
  }
  // Stare akcje bez group (gdyby coś zostało) — traktuj jak block dla pihole
  if (!block.length && !util.length && !tool.length && actions.length) {
    return { block: actions, util: [], tool: [] };
  }
  return { block, util, tool };
}

function renderBlockActions(collector) {
  const { block } = splitActions(collector);
  if (!block.length) return "";
  const mode = piholeBlockMode(collector);
  return `<div class="actions actions--segment">
    ${block.map((action) => {
      let active = false;
      if (action.id === "block_on") active = mode.on;
      else if (action.id === "block_off_5") {
        active = !mode.on && (mode.off === "5" || mode.off === "any");
      } else if (action.id === "block_off_15") {
        active = !mode.on && (mode.off === "15" || mode.off === "any");
      }
      return actionButton(action, {
        collectorId: collector.id,
        active,
        mark: true,
      });
    }).join("")}
  </div>`;
}

function renderUtilActions(collector) {
  return "";
}

function renderToolActions(collector) {
  return "";
}

/* ---------- karta ---------- */

/** L-narożniki — shell / strefa / sekcja (FUI brackets). */
function towerCorners(cls = "tower-corner") {
  return `<span class="${cls} tl" aria-hidden="true"></span>
    <span class="${cls} tr" aria-hidden="true"></span>
    <span class="${cls} bl" aria-hidden="true"></span>
    <span class="${cls} br" aria-hidden="true"></span>`;
}

/** Pionowa szyna indeksów (SCADA edge rail). */
function towerIndexRail(count = 9) {
  const marks = Array.from({ length: count }, (_, i) => {
    const n = String(i).padStart(2, "0");
    const major = i % 2 === 0 ? " is-major" : "";
    return `<span class="fui-rail-mark${major}"><i></i><b>${n}</b></span>`;
  }).join("");
  return `<div class="fui-rail fui-rail--y" aria-hidden="true">${marks}</div>`;
}

/** Pozioma skala godzin wykresu. */
function towerPlotXScale() {
  return `<div class="fui-xscale" aria-hidden="true">
    <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
  </div>`;
}

/** Pionowa skala wykresu (indeksy, nie wartości live). */
function towerPlotYScale() {
  return `<div class="fui-yscale" aria-hidden="true">
    <span>MAX</span><span>·</span><span>·</span><span>MID</span><span>·</span><span>·</span><span>0</span>
  </div>`;
}

function metricByLabel(metrics, label) {
  return (metrics || []).find((m) => String(m.label || "").toUpperCase() === label) || null;
}

/**
 * Command tower — lewa strefa (gęsty FUI, nie pusta karta).
 * Kontrakt danych bez zmian (layout:"hero" + metryki).
 */
function renderTowerHeroZone(collector) {
  const status = collector.status || "error";
  const metrics = collector.metrics || [];
  const chartDimmed = status === "warning";
  const primary = pickHeroPrimary(metrics);
  const statusMetrics = metrics.filter((m) => m.type === "status");
  const code = STATUS_CODE[status] || "ERR";
  const today = metricByLabel(metrics, "TODAY");
  const pct = metricByLabel(metrics, "% BLOCK");
  const clients = metricByLabel(metrics, "CLIENTS");

  if (collector.error && !metrics.length) {
    return `<section class="tower-zone tower-zone--hero" data-id="${esc(collector.id)}" data-status="${esc(status)}">
      ${towerCorners()}
      <div class="card-error">${esc(collector.error)}</div>
    </section>`;
  }

  const valueHtml = primary ? formatDigitsHtml(primary.value) : "—";
  const label = primary ? esc(primary.label) : "BLOCKED";

  return `<section class="tower-zone tower-zone--hero" data-id="${esc(collector.id)}" data-status="${esc(status)}">
    ${towerCorners()}
    <div class="fui-hatch" aria-hidden="true"></div>
    ${towerIndexRail(9)}
    <div class="tower-zone-inner">
      <header class="tower-band">
        <span class="tower-band-sec">SEC.01</span>
        <span class="tower-band-sep">|</span>
        <span class="tower-band-id">CH.DNS</span>
        <span class="tower-band-sep">//</span>
        <span class="tower-band-name">${esc(collector.label).toUpperCase()}</span>
        <span class="tower-band-sep">//</span>
        <span class="tower-band-key">${label}</span>
        <span class="tower-band-meta">SYNC 10M</span>
        <span class="tower-band-code" data-status="${esc(status)}">${esc(code)}</span>
      </header>

      <div class="tower-section tower-section--readout" data-state="${esc(primary?.state || "")}">
        ${towerCorners("sec-corner")}
        <div class="tower-section-tag">PRI · READOUT</div>
        <div class="tower-readout">
          <div class="tower-readout-value">${valueHtml}</div>
          <div class="tower-readout-side">
            <div class="tower-readout-tag">BLOCKED</div>
            <div class="tower-readout-win">T−24H</div>
            <div class="tower-readout-hash">0xA1</div>
            <div class="tower-readout-unit">COUNT</div>
          </div>
        </div>
        <div class="tower-microstrip" aria-hidden="true">
          <span class="tower-micro"><em>TODAY</em><b>${esc(today ? today.value : "—")}</b></span>
          <span class="tower-micro"><em>%BLK</em><b>${esc(pct ? `${pct.value}%` : "—")}</b></span>
          <span class="tower-micro"><em>CLI</em><b>${esc(clients ? clients.value : "—")}</b></span>
          <span class="tower-micro"><em>WIN</em><b>24H</b></span>
          <span class="tower-micro"><em>SRC</em><b>FTL</b></span>
        </div>
      </div>

      <div class="tower-section tower-section--plot">
        ${towerCorners("sec-corner")}
        <div class="tower-plot-head">
          <span class="tower-plot-ch">CH.02</span>
          <span class="tower-plot-label">HIST · QUERY STREAM</span>
          <span class="tower-plot-unit">24H / 10M BUCKET · QPS TRACE</span>
        </div>
        <div class="tower-plot-body">
          ${towerPlotYScale()}
          <div class="tower-plot-main">
            ${renderChart(collector.chart, { wide: true, dimmed: chartDimmed, compact: true })}
            ${towerPlotXScale()}
          </div>
        </div>
      </div>

      <footer class="tower-ops">
        <div class="tower-ops-tag">ACT · BLOCK</div>
        <div class="hero-status">${statusMetrics.map(renderBlockPlate).join("")}</div>
        ${renderBlockActions(collector)}
      </footer>
    </div>
  </section>`;
}

/** HUB spark: tylko CPU/RAM — bez TEMP (warn), żeby akcent został oliwkowy. */
function towerSysSparkChart(chart) {
  if (!chart || !Array.isArray(chart.series)) return null;
  const series = chart.series.filter((s) => {
    const role = s.role || "";
    const label = String(s.label || "").toUpperCase();
    return role === "accent" || role === "muted" || label === "CPU" || label === "RAM";
  }).filter((s) => String(s.label || "").toUpperCase() !== "TEMP");
  if (!series.length) return null;
  return { ...chart, series };
}

/**
 * Gęsty meter FUI: kanał, strefy WARN/CRIT, skala — bez zmiany API.
 */
function renderTowerMeter(metric, index) {
  const pct = parsePercentValue(metric.value);
  const state = metric.state || "";
  const label = String(metric.label || "MET").toUpperCase();
  const ch = `CH.${String(index + 1).padStart(2, "0")}`;
  const ticks = Array.from({ length: 19 }, (_, i) => {
    const major = i % 5 === 0 ? " is-major" : "";
    return `<span class="meter-tick${major}"></span>`;
  }).join("");
  return `<div class="metric metric--meter meter-channel" data-state="${esc(state)}">
    <div class="meter-channel-head">
      <span class="meter-ch">${esc(ch)}</span>
      <span class="meter-name">${esc(label)}</span>
      <span class="meter-kind">%LOAD</span>
      <span class="meter-value"><span class="meter-num">${pct}</span><span class="meter-unit">%</span></span>
    </div>
    <div class="meter-track">
      <div class="meter-fill" data-state="${esc(state)}" style="width:${pct}%"></div>
      <div class="meter-zones" aria-hidden="true">
        <span class="meter-zone meter-zone--warn" style="left:70%"></span>
        <span class="meter-zone meter-zone--crit" style="left:90%"></span>
      </div>
      <div class="meter-ticks" aria-hidden="true">${ticks}</div>
    </div>
    <div class="meter-scale" aria-hidden="true">
      <span>0</span><span>25</span><span>50</span><span>70</span><span>90</span><span>100</span>
    </div>
    <div class="meter-foot" aria-hidden="true">
      <span>NOM · OK&lt;70</span>
      <span>WARN ≥70</span>
      <span>CRIT ≥90</span>
    </div>
  </div>`;
}

/**
 * Command tower — prawa strefa: kanały CPU/RAM + płyta statusu.
 */
function renderTowerMetersZone(collector, overallStatus) {
  const status = collector.status || "error";
  const metrics = collector.metrics || [];
  const code = STATUS_CODE[status] || "ERR";
  const overallKey = STATUS_LABEL[overallStatus] ? overallStatus : status;
  const overall = STATUS_LABEL[overallKey] || "—";

  if (collector.error && !metrics.length) {
    return `<section class="tower-zone tower-zone--meters" data-id="${esc(collector.id)}" data-status="${esc(status)}">
      ${towerCorners()}
      <div class="card-error">${esc(collector.error)}</div>
    </section>`;
  }

  const meterMetrics = metrics.filter(
    (m) => m.type === "number" || m.type === "percent" || m.type === "bar",
  );
  const meters = meterMetrics.map((m, i) => renderTowerMeter(m, i)).join("");

  return `<section class="tower-zone tower-zone--meters" data-id="${esc(collector.id)}" data-status="${esc(status)}">
    ${towerCorners()}
    <div class="fui-hatch" aria-hidden="true"></div>
    ${towerIndexRail(7)}
    <div class="tower-zone-inner">
      <header class="tower-band">
        <span class="tower-band-sec">SEC.02</span>
        <span class="tower-band-sep">|</span>
        <span class="tower-band-id">CH.SYS</span>
        <span class="tower-band-sep">//</span>
        <span class="tower-band-name">LOAD</span>
        <span class="tower-band-meta">POLL 5S</span>
        <span class="tower-band-code" data-status="${esc(status)}">${esc(code)}</span>
      </header>
      <div class="tower-section tower-section--meters">
        ${towerCorners("sec-corner")}
        <div class="tower-section-tag">PRI · TELEMETRY</div>
        <div class="tower-meters">
          ${meters || `<div class="empty-state">no meters</div>`}
        </div>
        <div class="tower-spark">
          <div class="tower-spark-head">
            <span class="tower-plot-ch">CH.03</span>
            <span>TRACE · CPU/RAM</span>
            <span class="tower-spark-unit">~3M WINDOW</span>
          </div>
          <div class="tower-spark-legend" aria-hidden="true">
            <span class="lg-accent">CPU</span>
            <span class="lg-muted">RAM</span>
          </div>
          ${renderChart(towerSysSparkChart(collector.chart), { wide: true, compact: true, bare: true })}
        </div>
      </div>
      <div class="tower-plate" data-status="${esc(overallKey)}">
        ${towerCorners("sec-corner")}
        <div class="tower-plate-head">
          <span>PLT · NODE</span>
          <span class="tower-plate-id">ID MB-01</span>
        </div>
        <div class="tower-plate-row">
          <span class="tower-plate-k">NODE</span>
          <span class="tower-plate-v">MOTHER-BASE</span>
        </div>
        <div class="tower-plate-row">
          <span class="tower-plate-k">STATE</span>
          <span class="tower-plate-v tower-plate-state">${esc(overall)}</span>
        </div>
        <div class="tower-plate-row">
          <span class="tower-plate-k">LINK</span>
          <span class="tower-plate-v">127.0.0.1</span>
        </div>
        <div class="tower-plate-row">
          <span class="tower-plate-k">BUS</span>
          <span class="tower-plate-v">HUB/OPS</span>
        </div>
        <div class="tower-plate-foot" aria-hidden="true">
          <span>CRC OK</span><span>AUTH LOCAL</span><span>MODE LIVE</span>
        </div>
      </div>
    </div>
  </section>`;
}

/** HUB = jedna konsola tower (strefy + szyna), gęsty FUI. */
function renderHubTower(data) {
  const list = data.collectors || [];
  const hero = list.find((c) => (c.layout || "default") === "hero") || null;
  const system = withMetrics(findCollector(data, "system"), HUB_SYSTEM_LABELS);
  if (!hero && !(system && (system.metrics || []).length)) {
    return `<div class="empty-state">no active modules</div>`;
  }
  const left = hero
    ? renderTowerHeroZone(hero)
    : `<section class="tower-zone tower-zone--hero"><div class="empty-state">dns offline</div></section>`;
  const right = system && (system.metrics || []).length
    ? renderTowerMetersZone(system, data.status)
    : `<section class="tower-zone tower-zone--meters"><div class="empty-state">sys offline</div></section>`;

  const spine = Array.from({ length: 11 }, (_, i) => {
    const n = String(i).padStart(2, "0");
    return `<span class="tower-spine-tick${i % 2 === 0 ? " is-major" : ""}"><i></i><b>${n}</b></span>`;
  }).join("");

  return `<div class="tower" data-status="${esc(data.status || "error")}">
    ${towerCorners("tower-frame-corner")}
    <div class="tower-mast" aria-hidden="true">
      <span>MB-OPS</span><span>//</span><span>COMMAND TOWER</span><span>//</span>
      <span>LAYOUT A</span><span class="tower-mast-gap"></span>
      <span>BUS LIVE</span><span>·</span><span>OLED 1024×600</span>
    </div>
    <div class="tower-body">
      ${left}
      <div class="tower-spine" aria-hidden="true">${spine}</div>
      ${right}
    </div>
  </div>`;
}

function renderCard(collector, index) {
  const status = collector.status || "error";
  const metrics = collector.metrics || [];
  const layout = collector.layout || "default";
  const isHero = layout === "hero";
  const idx = String(index + 1).padStart(2, "0");
  const chartDimmed = isHero && status === "warning";

  const big = metrics.filter((m) => m.type === "number" || m.type === "percent");
  const statusMetrics = metrics.filter((m) => m.type === "status");
  const rest = metrics.filter(
    (m) => m.type !== "number" && m.type !== "percent" && m.type !== "status",
  );

  let body = "";

  if (collector.error && !metrics.length) {
    body = `<div class="card-error">${esc(collector.error)}</div>`;
  } else if (isHero) {
    /* DNS / fokus: pełny hero (wszystkie metryki + wykres) — HUB używa tower. */
    const blockHtml = renderBlockActions(collector);
    const left = `
      <div class="hero-left">
        ${big.length ? `<div class="metrics-row metrics-row--${Math.min(big.length, 4)}">${big.map(renderMetric).join("")}</div>` : ""}
        <div class="hero-rail">
          <div class="hero-status">${statusMetrics.map(renderBlockPlate).join("")}</div>
          ${blockHtml}
        </div>
        ${rest.map(renderMetric).join("")}
      </div>`;
    const right = `<div class="hero-right">${renderChart(collector.chart, { wide: true, dimmed: chartDimmed })}</div>`;
    body = left + right;
    if (collector.error) {
      body += `<div class="card-error">${esc(collector.error)}</div>`;
    }
  } else {
    body = `<div class="card-main">
      ${big.length ? `<div class="metrics-row metrics-row--${Math.min(big.length, 4)}">${big.map(renderMetric).join("")}</div>` : ""}
      ${statusMetrics.map(renderMetric).join("")}
      ${rest.map(renderMetric).join("")}
    </div>`;
    body += renderChart(collector.chart);
    if (collector.error) {
      body += `<div class="card-error">${esc(collector.error)}</div>`;
    }
  }

  const layoutClass = isHero ? " card--hero" : "";
  return `<article class="card${layoutClass}" data-id="${esc(collector.id)}" data-status="${esc(status)}">
    <header class="card-head">
      <span class="card-index">0x${idx}</span>
      <span class="card-title">${esc(collector.label)}</span>
      <span class="card-code">${STATUS_CODE[status] || "ERR"}</span>
    </header>
    <div class="card-body${isHero ? " card-body--hero" : ""}">${body}</div>
  </article>`;
}

/* ---------- SVC / MEDIA / focus pages ---------- */

function findCollector(data, id) {
  return (data.collectors || []).find((c) => c.id === id) || null;
}

function servicesCollector(data) {
  return findCollector(data, "services");
}

function serviceStatusMetrics(collector) {
  return (collector.metrics || []).filter((m) => m.type === "status");
}

function serviceSummary(collector) {
  const nums = (collector.metrics || []).filter((m) => m.type === "number");
  const up = nums.find((m) => String(m.label).toUpperCase() === "UP");
  const down = nums.find((m) => String(m.label).toUpperCase() === "DOWN");
  return { up: up ? up.value : "—", down: down ? down.value : "—" };
}

function withMetrics(collector, labelSet) {
  if (!collector) return null;
  return {
    ...collector,
    metrics: (collector.metrics || []).filter((m) =>
      labelSet.has(String(m.label || "").toUpperCase()),
    ),
  };
}

function metricValue(collector, label) {
  const m = (collector?.metrics || []).find(
    (x) => String(x.label).toUpperCase() === label,
  );
  return m ? m.value : "—";
}

/** Karta jednostki systemd — ten sam chrome co HUB (pasek statusu, L-feel). */
function renderServiceCard(metric, index, options = {}) {
  const status = metric.state || "error";
  const idx = String(index + 1).padStart(2, "0");
  const note = options.showNote && metric.note
    ? `<div class="svc-note">${esc(metric.note)}</div>`
    : "";
  const sub = options.subtitle
    ? `<div class="svc-sub">${esc(options.subtitle)}</div>`
    : "";
  return `<article class="card svc-card" data-id="${esc(metric.id || metric.label)}" data-status="${esc(status)}">
    <header class="card-head">
      <span class="card-index">0x${idx}</span>
      <span class="card-title">${esc(metric.label)}</span>
      <span class="card-code">${STATUS_CODE[status] || "ERR"}</span>
    </header>
    <div class="card-body svc-card-body">
      <div class="svc-state" data-state="${esc(status)}">
        <span class="mark" data-state="${esc(status)}"></span>
        <span class="svc-value">${esc(metric.value)}</span>
      </div>
      ${sub}
      ${note}
    </div>
  </article>`;
}

function renderSvcView(collector) {
  if (!svcGrid) return;
  if (!collector) {
    svcGrid.innerHTML = `<div class="empty-state">services offline</div>`;
    if (svcMeta) svcMeta.textContent = "NO DATA";
    return;
  }
  if (collector.error && !serviceStatusMetrics(collector).length) {
    svcGrid.innerHTML = `<div class="empty-state">${esc(collector.error)}</div>`;
    if (svcMeta) svcMeta.textContent = "ERR";
    return;
  }
  const units = serviceStatusMetrics(collector);
  const sum = serviceSummary(collector);
  if (svcMeta) svcMeta.textContent = `UP ${sum.up} · DOWN ${sum.down}`;
  if (!units.length) {
    svcGrid.innerHTML = `<div class="empty-state">no units</div>`;
    return;
  }
  svcGrid.innerHTML = units.map((m, i) => renderServiceCard(m, i)).join("");
}

function renderMediaView(collector) {
  if (!mediaGrid) return;
  if (!collector) {
    mediaGrid.innerHTML = `<div class="empty-state">services offline</div>`;
    return;
  }
  const units = serviceStatusMetrics(collector).filter((m) => {
    if (m.media) return true;
    const id = String(m.id || "").toLowerCase();
    const label = String(m.label || "").toUpperCase();
    return id === "jellyfin" || id === "samba" || label === "JELLYFIN" || label === "SMB";
  });
  if (!units.length) {
    mediaGrid.innerHTML = `<div class="empty-state">no media units</div>`;
    return;
  }
  const allUp = units.every((m) => m.state === "ok");
  if (mediaMeta) {
    mediaMeta.textContent = allUp ? "LINK READY" : "CHECK UNITS";
  }
  mediaGrid.innerHTML = units.map((m, i) => {
    const sub = String(m.id || m.label).toLowerCase() === "samba"
      || String(m.label).toUpperCase() === "SMB"
      ? "SAMBA SHARE"
      : "STREAM";
    return renderServiceCard(m, i, { showNote: true, subtitle: sub });
  }).join("");
}

function renderFocusCollector(container, collector, emptyMsg) {
  if (!container) return;
  if (!collector) {
    container.innerHTML = `<div class="empty-state">${esc(emptyMsg || "offline")}</div>`;
    return;
  }
  if (collector.error && !(collector.metrics || []).length) {
    container.innerHTML = `<div class="empty-state">${esc(collector.error)}</div>`;
    return;
  }
  container.innerHTML = renderCard(collector, 0);
}

function renderDnsView(data) {
  const c = findCollector(data, "pihole");
  if (dnsMeta) {
    dnsMeta.textContent = c
      ? `${STATUS_CODE[c.status] || "ERR"} · ${metricValue(c, "CLIENTS")} CLI`
      : "NO DATA";
  }
  renderFocusCollector(dnsGrid, c, "pihole offline");
}

function renderDiskView(data) {
  const c = findCollector(data, "smart");
  if (diskMeta) {
    diskMeta.textContent = c
      ? `${STATUS_CODE[c.status] || "ERR"} · FREE ${metricValue(c, "FREE")}`
      : "NO DATA";
  }
  renderFocusCollector(diskGrid, c, "ssd offline");
}

function renderSysView(data) {
  const raw = findCollector(data, "system");
  const c = withMetrics(raw, SYS_EXTRA_LABELS);
  if (sysMeta) {
    sysMeta.textContent = c
      ? `THRTL ${metricValue(c, "THRTL")} · LOAD ${metricValue(c, "LOAD")}`
      : "NO DATA";
  }
  renderFocusCollector(sysGrid, c, "system offline");
}

function renderLanCard(systemCollector) {
  const lan = withMetrics(systemCollector, NET_LAN_LABELS);
  if (!lan || !(lan.metrics || []).length) {
    return `<div class="empty-state">lan offline</div>`;
  }
  // Osobna etykieta karty — nie mylić z SYSTEM PI na HUB.
  return renderCard({
    ...lan,
    id: "lan",
    label: "LAN IFACE",
    icon: "cpu",
    chart: null,
    actions: [],
  }, 1);
}

function renderNetView(data) {
  if (!netGrid) return;
  const vpn = findCollector(data, "wireguard");
  const sys = findCollector(data, "system");
  if (netMeta) {
    const iface = metricValue(sys, "IFACE");
    netMeta.textContent = vpn
      ? `${STATUS_CODE[vpn.status] || "ERR"} · ${iface}`
      : `LAN · ${iface}`;
  }
  const parts = [];
  if (vpn) parts.push(renderCard(vpn, 0));
  else parts.push(`<div class="empty-state">vpn offline</div>`);
  parts.push(renderLanCard(sys));
  netGrid.innerHTML = parts.join("");
}

/* ---------- nawigacja stron ---------- */

function pageFromHash() {
  const raw = (location.hash || "").replace(/^#/, "").toLowerCase();
  return PAGES.includes(raw) ? raw : "hub";
}

function setPage(page, options = {}) {
  const next = PAGES.includes(page) ? page : "hub";
  currentPage = next;

  document.querySelectorAll(".view").forEach((el) => {
    const on = el.dataset.page === next;
    el.classList.toggle("is-active", on);
    el.hidden = !on;
  });

  if (pageNav) {
    pageNav.querySelectorAll(".page-tab").forEach((btn) => {
      const on = btn.dataset.page === next;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  if (footPageEl) footPageEl.textContent = next.toUpperCase();

  if (options.updateHash !== false) {
    const want = `#${next}`;
    if (location.hash !== want) {
      history.replaceState(null, "", want);
    }
  }

  if (lastDashboard) {
    paintPage(lastDashboard);
  }
}

function paintPage(data) {
  const svc = servicesCollector(data);
  if (currentPage === "hub") {
    /* Layout A · Command tower — hero metrics only (BLOCKED + CPU/RAM). */
    if (grid) {
      grid.classList.add("dashboard-grid--tower");
      grid.innerHTML = renderHubTower(data);
    }
  } else if (currentPage === "dns") {
    renderDnsView(data);
  } else if (currentPage === "net") {
    renderNetView(data);
  } else if (currentPage === "disk") {
    renderDiskView(data);
  } else if (currentPage === "sys") {
    renderSysView(data);
  } else if (currentPage === "svc") {
    renderSvcView(svc);
  } else if (currentPage === "media") {
    renderMediaView(svc);
  }
}

if (pageNav) {
  pageNav.addEventListener("click", (event) => {
    const btn = event.target.closest(".page-tab");
    if (!btn || !pageNav.contains(btn)) return;
    setPage(btn.dataset.page);
  });
}

window.addEventListener("hashchange", () => {
  setPage(pageFromHash(), { updateHash: false });
});

/* Klawiatura: 1–7 lub strzałki — debug bez dotyku. */
document.addEventListener("keydown", (event) => {
  if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
  const key = event.key;
  const digit = key >= "1" && key <= "7" ? Number(key) - 1 : -1;
  if (digit >= 0 && digit < PAGES.length) setPage(PAGES[digit]);
  else if (key === "ArrowLeft" || key === "ArrowRight") {
    const i = PAGES.indexOf(currentPage);
    const delta = key === "ArrowRight" ? 1 : -1;
    setPage(PAGES[(i + delta + PAGES.length) % PAGES.length]);
  }
});

/* ---------- dashboard ---------- */

function setOverall(status) {
  const key = STATUS_LABEL[status] ? status : "error";
  const prev = overallEl.dataset.status;
  overallEl.dataset.status = key;
  overallEl.textContent = STATUS_LABEL[key];

  // Alert pulse — tylko przy wejściu w ERROR (nie przy każdym pollu)
  if (key === "error" && prev !== "error") {
    overallEl.classList.remove("is-alert-pulse");
    // reflow, żeby animacja odpaliła się ponownie
    void overallEl.offsetWidth;
    overallEl.classList.add("is-alert-pulse");
  }
  if (key !== "error") {
    overallEl.classList.remove("is-alert-pulse");
  }
}

async function refreshDashboard() {
  if (actionBusy) return;

  try {
    const response = await fetch("/api/dashboard", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    lastDashboard = data;

    setOverall(data.status);
    paintPage(data);
    footUptimeEl.textContent = `UP ${data.uptime || "—"}`;
    footModeEl.textContent = "LIVE";
  } catch (err) {
    setOverall("error");
    footModeEl.textContent = "DOWN";
    if (currentPage === "hub" && grid && !grid.children.length) {
      grid.innerHTML = `<div class="empty-state">link down · ${esc(err.message)}</div>`;
    }
    console.warn("dashboard refresh failed:", err);
  }
}

async function runAction(collectorId, actionId, button) {
  if (actionBusy) return;

  actionBusy = true;
  button.classList.add("is-busy");
  button.disabled = true;

  try {
    const response = await fetch(
      `/api/collectors/${encodeURIComponent(collectorId)}/actions/${encodeURIComponent(actionId)}`,
      { method: "POST" },
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.detail || `HTTP ${response.status}`);
    }
    if (collectorId === "pihole") {
      try {
        if (actionId === "block_off_5") sessionStorage.setItem("oh-pihole-off", "5");
        else if (actionId === "block_off_15") sessionStorage.setItem("oh-pihole-off", "15");
        else if (actionId === "block_on") sessionStorage.removeItem("oh-pihole-off");
      } catch (_) { /* ignore */ }
    }
    showToast(payload.message || "done", actionId.startsWith("block_off") ? "warn" : "ok");
  } catch (err) {
    showToast(String(err.message || err), "error");
  } finally {
    actionBusy = false;
    await refreshDashboard();
  }
}

grid.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button || !grid.contains(button)) return;
  runAction(button.dataset.collector, button.dataset.action, button);
});

/* Akcje też na stronach fokusowych (DNS ma przyciski Pi-hole). */
document.querySelector(".shell")?.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button || grid?.contains(button)) return;
  runAction(button.dataset.collector, button.dataset.action, button);
});

tickClock();
setInterval(tickClock, 1000);

/* Start na hashu (np. kiosk z zakładką #svc) */
setPage(pageFromHash(), { updateHash: true });

/* Codec boot splash — CONNECTING → LINK ESTABLISHED → fade out */
function runBootSplash() {
  const splash = document.getElementById("boot-splash");
  const label = document.getElementById("boot-label");
  if (!splash || !label) {
    refreshDashboard();
    setInterval(refreshDashboard, POLL_MS);
    return;
  }

  // Dashboard ładuje się w tle pod splash
  refreshDashboard();
  setInterval(refreshDashboard, POLL_MS);

  setTimeout(() => {
    label.textContent = "LINK ESTABLISHED";
    label.classList.add("is-ok");
    splash.classList.add("is-linked");
  }, 900);

  setTimeout(() => {
    splash.classList.add("is-done");
  }, 1500);

  setTimeout(() => {
    splash.hidden = true;
    splash.remove();
  }, 1900);
}

runBootSplash();
