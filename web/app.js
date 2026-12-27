const $ = (id) => document.getElementById(id);

const COPY = {
  queue: ["Queue", "Scan to look first and choose, or Grab to download everything."],
  preview: ["Preview", "Click to choose pictures. Shift-click takes a range. Double-click opens one."],
  history: ["History", "Finished downloads and scans."],
  library: ["Library", "Everything saved in your download folder."],
  sites: ["Sites", "Click a site to add an example link, then change it to yours."],
  settings: ["Settings", "Where files go, how they are named, and which sites you are signed in to."],
};
const VIEWS = Object.keys(COPY);

const svg = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
const ICO = {
  inbox: svg(`<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/>`),
  picture: svg(`<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 18 5-5 3.5 3.5L16 13l5 5"/>`),
  globe: svg(`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>`),
  clock: svg(`<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>`),
  search: svg(`<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.2-3.2"/>`),
  refresh: svg(`<path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4l1.7-2M20 20v-5h-5"/>`),
  link: svg(`<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`),
  log: svg(`<path d="M5 6h14M5 11h14M5 16h9"/>`),
  bin: svg(`<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>`),
  open: svg(`<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>`),
  folder: svg(`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>`),
  play: svg(`<path d="M7 5v14l12-7z"/>`),
};

const state = {
  jobs: [],
  scanItems: {},
  settings: {},
  view: "queue",
  layout: localStorage.getItem("stillheart-layout") || "thumbs",
  engine: {},
  kind: "all",
  scanId: "",
  selected: new Set(),
  lastIndex: null,
  health: null,
  disk: null,
  sites: [],
  sitesTotal: 0,
  logs: {},
  jobQuery: "",
  historyStatus: "all",
  libraryKind: "all",
  libraryFiles: [],
  libraryTotal: 0,
  sending: false,
};

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtElapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${Math.max(0, Math.round(n))} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let u = -1;
  do {
    n /= 1024;
    u += 1;
  } while (n >= 1024 && u < units.length - 1);
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[u]}`;
}

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return String(url || "").slice(0, 48);
  }
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function thumbSrc(url, stamp) {
  if (!url) return "";
  return `/api/thumb?u=${encodeURIComponent(url)}${stamp ? `&v=${Math.round(stamp)}` : ""}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { headers: { "Content-Type": "application/json", ...(opts.headers || {}) }, ...opts });
  } catch {
    throw new Error("Still Heart stopped answering. Close it and open it again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data && data.detail;
    throw new Error(typeof detail === "string" ? detail : "Something went wrong. Try again.");
  }
  return data;
}
const post = (path, body) => api(path, { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });

/* Run something the user asked for, and say so in plain words if it fails. */
async function attempt(work) {
  try {
    return await work();
  } catch (err) {
    toast(err.message, "critical");
    return null;
  }
}

async function reloadJobs() {
  const data = await api("/api/jobs");
  state.jobs = data.jobs || [];
  render();
}

function askConfirm({ title, copy = "", ok = "OK", option = "" }) {
  const dialog = $("confirm-modal");
  if (dialog.open) return Promise.resolve({ yes: false, extra: false });
  $("confirm-title").textContent = title;
  $("confirm-copy").textContent = copy;
  $("confirm-copy").hidden = !copy;
  $("confirm-ok").textContent = ok;
  $("confirm-option").hidden = !option;
  $("confirm-option-box").checked = false;
  $("confirm-option-label").textContent = option;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        const yes = dialog.returnValue === "yes";
        resolve({ yes, extra: yes && !!option && $("confirm-option-box").checked });
      },
      { once: true }
    );
  });
}

function toast(msg, kind = "ok") {
  if (!msg) return;
  const host = $("toasts");
  const same = [...host.children].find((el) => el.textContent === msg && !el.classList.contains("out"));
  if (same) same.remove();
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  host.appendChild(el);
  while (host.children.length > 4) host.firstElementChild.remove();
  // Shown again each time, so it sits above a dialog that opened since.
  if (host.showPopover) {
    if (host.matches(":popover-open")) host.hidePopover();
    host.showPopover();
  }
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => {
      el.remove();
      if (host.hidePopover && !host.children.length && host.matches(":popover-open")) host.hidePopover();
    }, 220);
  }, kind === "critical" ? 7000 : 4200);
}

const LIVE = ["queued", "starting", "scanning", "downloading", "stopping"];
const RUNNING = ["starting", "scanning", "downloading", "stopping"];
const TERMINAL = ["done", "error", "stopped", "partial"];
const ISSUES = ["error", "stopped", "partial"];

const activeJobs = () => state.jobs.filter((j) => LIVE.includes(j.status));
const historyJobs = () => state.jobs.filter((j) => TERMINAL.includes(j.status));
const issueJobs = () => state.jobs.filter((j) => ISSUES.includes(j.status));
const scanJobs = () => state.jobs.filter((j) => j.kind === "scan");
const jobById = (id) => state.jobs.find((j) => j.id === id);
const jobTitle = (job) => (job.title && job.title !== job.url ? job.title : hostOf(job.url));

function listedJobs() {
  const q = state.jobQuery.trim().toLowerCase();
  let list = state.view === "history" ? historyJobs() : activeJobs();
  if (state.view === "history") {
    if (state.historyStatus === "saved") list = list.filter((j) => j.status === "done" && j.kind !== "scan");
    else if (state.historyStatus === "issues") list = list.filter((j) => ISSUES.includes(j.status));
    else if (state.historyStatus === "scans") list = list.filter((j) => j.kind === "scan");
  }
  if (!q) return list;
  return list.filter((j) =>
    `${j.title || ""} ${j.url || ""} ${j.extractor || ""} ${j.author || ""} ${j.error || ""}`.toLowerCase().includes(q)
  );
}
function currentScan() {
  const scans = scanJobs();
  return scans.find((j) => j.id === state.scanId) || scans.find((j) => (j.item_count || 0) > 0) || scans[0] || null;
}

// Selections are preview indices of one scan, so they must never carry over to
// another scan: the same numbers would pick different files there.
function selectScan(id) {
  if (state.scanId === id) return;
  state.scanId = id || "";
  state.selected = new Set();
  state.lastIndex = null;
  $("shot-grid").dataset.key = "";
}

function setView(view) {
  const moved = state.view !== view;
  state.view = view;
  document.querySelectorAll(".tab").forEach((btn) => {
    const on = btn.dataset.view === view;
    btn.classList.toggle("is-on", on);
    if (on) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  const [title, lede] = COPY[view];
  $("view-title").textContent = title;
  $("view-lede").textContent = lede;
  const lists = view === "queue" || view === "history";
  $("composer").hidden = view !== "queue";
  $("jobs").hidden = !lists;
  $("history-pills").hidden = view !== "history";
  $("preview-wrap").hidden = view !== "preview";
  $("library-wrap").hidden = view !== "library";
  $("sites-wrap").hidden = view !== "sites";
  $("settings-wrap").hidden = view !== "settings";
  if (moved) $("work-body").scrollTop = 0;
  if (view === "sites") loadSites($("site-search").value || "");
  if (view === "preview") pullScanItems();
  if (view === "library") loadLibrary();
  render();
}

function applyEngine(info) {
  state.engine = info || state.engine || {};
  const cur = state.engine.current || ((state.health && state.health.runtime) || {}).gallery_dl_version || "";
  const ready = !state.health || (state.health.runtime || {}).ok;
  $("nav-update").hidden = !state.engine.available;
  $("nav-update").title = "The downloader has an update";
  $("update-engine").hidden = !state.engine.available;
  $("engine-copy").textContent = !ready
    ? "The downloader is missing. Put gallery-dl.exe next to Still Heart, then open it again."
    : state.engine.available
      ? `gallery-dl ${state.engine.latest} is out. You have ${state.engine.current}.`
      : !cur
        ? "gallery-dl is ready."
        : state.engine.checked
          ? `gallery-dl ${cur}, the latest version.`
          : `gallery-dl ${cur}`;
}

function renderHealth() {
  const health = state.health || {};
  const rt = health.runtime || {};
  applyEngine(health.engine);
  if (health.version) $("app-version").textContent = `Version ${health.version}`;
  if (health.credit) $("credit").textContent = health.credit;
  $("about-runtime").textContent = rt.ffmpeg
    ? "FFmpeg is ready, so Pixiv animations and video thumbnails work."
    : "FFmpeg wasn't found. Pictures still download, but Pixiv animations stay as separate frames.";
}

function renderDisk() {
  const d = state.disk || {};
  const el = $("disk");
  el.classList.toggle("warn", d.level === "warn");
  el.classList.toggle("critical", d.level === "critical");
  el.title = d.total_gb ? `${fmtBytes(d.free)} free of ${fmtBytes(d.total)}` : "Free disk space";
  $("disk-bar").style.width = `${Math.min(100, d.percent_used || 0)}%`;
  $("disk-free").textContent = d.total_gb ? `${fmtBytes(d.free)} free` : d.level === "critical" ? "Folder not found" : "Checking disk…";
  const banner = $("banner");
  const note = (d.alerts && d.alerts[0]) || "";
  banner.hidden = !(note && (d.level === "warn" || d.level === "critical"));
  banner.className = d.level === "critical" ? "banner critical" : "banner";
  if (banner.textContent !== note) banner.textContent = note;
}

const speedOf = (job) => Number((job.progress || {}).speed) || Number(job.size_speed) || 0;

function renderCounts() {
  const running = state.jobs.filter((j) => RUNNING.includes(j.status));
  const waiting = activeJobs().length;
  const issues = issueJobs().length;
  const set = (id, n) => {
    $(id).hidden = !n;
    $(id).textContent = n > 99 ? "99+" : String(n);
  };
  set("nav-count-queue", waiting);
  set("nav-count-preview", scanJobs().filter((j) => (j.item_count || 0) > 0 || LIVE.includes(j.status)).length);
  set("nav-count-history", issues);
  $("nav-count-history").title = `${plural(issues, "job")} to look at`;
  $("now").hidden = !running.length;
  $("now-text").textContent = `${running.length} running`;
  const speed = running.reduce((sum, j) => sum + (j.kind === "scan" ? 0 : speedOf(j)), 0);
  $("now-speed").textContent = speed ? `${fmtBytes(speed)}/s` : "";
  $("stop-all").hidden = state.view !== "queue" || !waiting;
  const past = state.view === "history";
  $("retry-all").hidden = !past || !issues;
  $("clear-history").hidden = !past || !historyJobs().length;
  // Nothing to find or arrange on an empty page.
  $("list-tools").hidden = past ? !historyJobs().length : state.view !== "queue" || !waiting;
}

function emptyHtml(title, copy, icon = "inbox", action = "") {
  return `<div class="empty">${ICO[icon]}<strong>${escapeHtml(title)}</strong><p>${escapeHtml(copy)}</p>${action}</div>`;
}

const STATES = {
  queued: ["Waiting", ""],
  starting: ["Starting", "live"],
  scanning: ["Scanning", "live"],
  downloading: ["Downloading", "live"],
  stopping: ["Stopping", "live"],
  done: ["Done", "ok"],
  error: ["Failed", "bad"],
  stopped: ["Stopped", "warn"],
  partial: ["Some missing", "warn"],
};

const held = (job) => job.status === "queued" && !!(state.disk && state.disk.blocked);

/* What a card shows besides its numbers. Only a change here rebuilds it. */
function jobSig(job) {
  return [
    job.id, job.status, job.title, job.extractor, job.sign_in, job.error, job.thumbnail, (job.preview_thumbs || []).length,
    !!job.item_count, !!job.files_count, !!job.output_path, (state.logs[job.id] || []).length, held(job),
  ].join("|");
}

/* The numbers, which change many times a second. */
function jobNumbers(job) {
  const p = job.progress || {};
  const saved = p.saved || job.files_count || 0;
  const live = LIVE.includes(job.status);
  const size = job.size || 0;
  const speed = speedOf(job);
  const bits = [];
  if (job.kind === "scan") {
    const n = job.item_count || p.current || 0;
    if (n || live) bits.push(live ? `${n.toLocaleString()} found` : plural(n, "picture"));
  } else if (live) {
    if (held(job)) bits.push("Waiting for free disk space");
    else if (job.status !== "queued") {
      bits.push(p.total ? `${(p.current || saved).toLocaleString()} of ${p.total.toLocaleString()}` : `${saved.toLocaleString()} saved`);
      if (size) bits.push(fmtBytes(size));
      if (speed) bits.push(`${fmtBytes(speed)}/s`);
      if (p.post_count > 1) bits.push(`post file ${p.post_num} of ${p.post_count}`);
      if (p.total && speed && size && saved > 0 && p.total > saved) {
        const eta = ((p.total - saved) * (size / saved)) / speed;
        if (eta > 0 && eta < 86400) bits.push(`${fmtElapsed(eta)} left`);
      }
    }
  } else {
    if (job.status_line === "Nothing new" || / new$/.test(job.status_line || "")) bits.push(job.status_line);
    const files = Math.max(saved, job.files_count || 0);
    if (files) bits.push(plural(files, "file"));
    if (size) bits.push(fmtBytes(size));
    if (p.skipped && !job.status_line.includes("ew")) bits.push(`${p.skipped.toLocaleString()} already saved`);
  }
  let percent = null;
  if (p.percent != null && Number(p.percent) > 0) percent = Math.min(100, p.percent);
  else if (p.total) percent = Math.min(100, (saved / p.total) * 100);
  return { text: bits.join("  ·  "), percent, time: p.elapsed ? fmtElapsed(p.elapsed) : "" };
}

const placeholder = (label) => `<span class="ph">${ICO.picture}<span>${escapeHtml(label)}</span></span>`;

function jobCard(job) {
  const id = escapeHtml(job.id);
  const site = job.extractor || hostOf(job.url);
  const [word, tone] = STATES[job.status] || [job.status, ""];
  const viewable = job.kind === "scan" ? !!job.item_count : !!job.files_count;
  const picture = job.thumbnail
    ? `<img class="thumb" src="${escapeHtml(thumbSrc(job.thumbnail))}" alt="" decoding="async" data-ph="${escapeHtml(site)}" />`
    : placeholder(site);
  const look = job.kind === "scan" ? "preview" : "view";
  const btn = (act, label, cls = "btn small", more = "") => `<button type="button" class="${cls}" data-act="${act}" data-id="${id}" ${more}>${label}</button>`;
  const tool = (act, label, icon) => btn(act, ICO[icon], `tool ${act}`, `title="${label}" aria-label="${label}"`);
  const main = [];
  if (["queued", "starting", "scanning", "downloading"].includes(job.status)) main.push(btn("stop", "Stop"));
  if (job.sign_in) main.push(btn("sign-in", "Sign in", "btn small primary", `data-site="${escapeHtml(job.sign_in)}"`));
  if (ISSUES.includes(job.status)) main.push(btn("retry", "Try again"));
  if (job.kind === "scan" && (viewable || LIVE.includes(job.status))) main.push(btn("preview", "Preview"));
  else if (viewable && job.status === "done") main.push(btn("view", "View"));
  if (job.kind !== "scan" && (job.output_path || job.files_count)) main.push(btn("open", "Folder"));
  const tools = [];
  if (job.status === "done" && job.kind !== "scan") tools.push(tool("retry", "Check for new pictures", "refresh"));
  tools.push(tool("copy", "Copy link", "link"), tool("log", "Show the log", "log"));
  if (job.status === "queued" || TERMINAL.includes(job.status)) tools.push(tool("remove", "Remove from the list", "bin"));
  const log = state.logs[job.id];
  const negs = job.kind === "scan" ? (job.preview_thumbs || []).slice(1, 7) : [];
  const nums = jobNumbers(job);
  const bar = RUNNING.includes(job.status) || (job.status === "partial" && nums.percent != null);
  return `<article class="job" data-status="${escapeHtml(job.status)}" data-id="${id}" data-sig="${escapeHtml(jobSig(job))}">
    ${viewable
      ? `<button type="button" class="thumb-wrap" data-act="${look}" data-id="${id}" aria-label="Look at ${escapeHtml(jobTitle(job))}">${picture}</button>`
      : `<div class="thumb-wrap">${picture}</div>`}
    <div class="meta">
      <h3 title="${escapeHtml(jobTitle(job))}">${escapeHtml(jobTitle(job))}</h3>
      <div class="sub"><span class="state ${tone}">${held(job) ? "Paused" : word}</span><span class="site">${escapeHtml(site)}</span><span class="elapsed">${nums.time}</span></div>
      <div class="stats" ${nums.text ? "" : "hidden"}>${escapeHtml(nums.text)}</div>
      <div class="job-url" title="${escapeHtml(job.url)}">${escapeHtml(job.url)}</div>
      ${negs.length ? `<div class="negs">${negs.map((t) => `<img src="${escapeHtml(thumbSrc(t))}" alt="" />`).join("")}</div>` : ""}
      ${bar ? `<div class="bar${nums.percent == null ? " unknown" : ""}"><i style="width:${nums.percent == null ? "" : `${nums.percent}%`}"></i></div>` : ""}
      ${job.error ? `<div class="job-error">${escapeHtml(job.error)}</div>` : ""}
    </div>
    <div class="actions">${main.join("")}<span class="tools">${tools.join("")}</span></div>
    ${log ? `<pre class="job-log">${escapeHtml(log.join("\n") || "Nothing written yet.")}</pre>` : ""}
  </article>`;
}

function patchNumbers(card, job) {
  const nums = jobNumbers(job);
  const put = (el, text) => {
    if (el && el.textContent !== text) el.textContent = text;
  };
  put(card.querySelector(".elapsed"), nums.time);
  const stats = card.querySelector(".stats");
  put(stats, nums.text);
  stats.hidden = !nums.text;
  const bar = card.querySelector(".bar");
  if (bar) {
    bar.classList.toggle("unknown", nums.percent == null);
    bar.firstElementChild.style.width = nums.percent == null ? "" : `${nums.percent}%`;
  }
}

function renderJobs() {
  const list = listedJobs();
  const el = $("jobs");
  $("list-count").textContent = list.length ? (state.view === "history" ? plural(list.length, "job") : `${list.length} in the queue`) : "";
  el.classList.toggle("layout-thumbs", state.layout === "thumbs");
  el.classList.toggle("layout-list", state.layout === "list");
  if (!list.length) {
    const filtered = state.jobQuery.trim() || (state.view === "history" && state.historyStatus !== "all");
    const html = filtered
      ? emptyHtml("Nothing matches", "Try another word or filter.", "search")
      : state.view === "history"
        ? emptyHtml("No history yet", "Downloads and scans are listed here once they finish.", "clock")
        : emptyHtml("Nothing in the queue", "Paste links above, or drop them anywhere in this window.", "inbox");
    if (el.dataset.empty !== html) el.innerHTML = html;
    el.dataset.empty = html;
    return;
  }
  el.dataset.empty = "";
  const stale = el.querySelector(".empty");
  if (stale) stale.remove();
  const cards = new Map([...el.querySelectorAll(".job")].map((node) => [node.dataset.id, node]));
  const keep = new Set(list.map((j) => j.id));
  for (const [id, node] of cards) if (!keep.has(id)) node.remove();
  const ordered = list.map((job) => {
    const prev = cards.get(job.id);
    if (prev && prev.dataset.sig === jobSig(job)) {
      patchNumbers(prev, job);
      return prev;
    }
    const wrap = document.createElement("template");
    wrap.innerHTML = jobCard(job).trim();
    const next = wrap.content.firstElementChild;
    if (prev) {
      reuseLoadedImages(prev, next);
      prev.replaceWith(next);
    }
    return next;
  });
  // Moving a card mid-click loses the click, so only move what's out of place.
  let place = el.firstElementChild;
  for (const node of ordered) {
    if (node === place) place = place.nextElementSibling;
    else el.insertBefore(node, place);
  }
}

// Carry pictures that are already on screen into the rebuilt card, so they
// don't blank and load again.
function reuseLoadedImages(prev, next) {
  const loaded = new Map();
  prev.querySelectorAll("img").forEach((im) => {
    if (im.complete && im.naturalWidth > 0) loaded.set(im.src, im);
  });
  next.querySelectorAll("img").forEach((im) => {
    const hit = loaded.get(im.src);
    if (!hit || hit.className !== im.className) return;
    loaded.delete(im.src);
    im.replaceWith(hit);
  });
}

/* ---------- preview ---------- */
const scanItemList = (scan) => (scan && state.scanItems[scan.id]) || [];

function visibleItems(scan) {
  const items = scanItemList(scan);
  const q = $("preview-search").value.trim().toLowerCase();
  if (state.kind === "all" && !q) return items;
  return items.filter((it) => {
    if (state.kind !== "all" && it.kind !== state.kind) return false;
    return !q || `${it.filename} ${it.title} ${it.author}`.toLowerCase().includes(q);
  });
}

const shape = (w, h) => (w > 0 && h > 0 ? Math.min(2.4, Math.max(0.62, w / h)).toFixed(3) : 1);

function shotHtml(it) {
  const src = it.thumb ? thumbSrc(it.thumb) : "";
  const known = it.width > 0 && it.height > 0;
  const stay = it.child || it.kind !== "image";
  const note = it.child ? "Album" : it.kind === "video" ? "Video" : it.kind === "gif" ? "GIF" : known ? `${it.width} × ${it.height}` : (it.extension || "").toUpperCase();
  const name = `${it.filename || "Untitled"}${it.extension ? `.${it.extension}` : ""}`;
  return `<button type="button" class="shot${state.selected.has(it.index) ? " is-on" : ""}" style="--r:${shape(it.width, it.height)}" data-index="${it.index}" aria-pressed="${state.selected.has(it.index)}" title="${escapeHtml(name)}">${
    src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" loading="lazy" decoding="async" data-ph="${escapeHtml(it.extension || it.kind || "")}" ${known ? "" : "data-shape"} />` : placeholder(it.extension || it.kind || "")
  }${note ? `<span class="note${stay ? " stay" : ""}">${escapeHtml(note)}</span>` : ""}<span class="tick"></span><span class="cap">${escapeHtml(name)}</span>${it.child ? "" : `<span class="peek" data-act="peek" title="Open">${ICO.open}</span>`}</button>`;
}

function renderPreview() {
  // Keep the scan the user just opened, even when it failed or found nothing.
  // Older empty scans stay in History so this menu does not grow forever.
  const scans = scanJobs().filter((j) => j.id === state.scanId || (j.item_count || 0) > 0 || LIVE.includes(j.status));
  const sel = $("preview-scan");
  const ids = scans.map((s) => s.id);
  if (sel.dataset.ids !== ids.join(",")) {
    sel.dataset.ids = ids.join(",");
    sel.innerHTML = scans.map((s) => `<option value="${escapeHtml(s.id)}"></option>`).join("");
  }
  scans.forEach((s, i) => {
    if (sel.options[i].textContent !== jobTitle(s)) sel.options[i].textContent = jobTitle(s);
  });
  if (!ids.includes(state.scanId)) selectScan(ids[0] || "");
  if (sel.value !== state.scanId) sel.value = state.scanId;
  const scan = scans.find((s) => s.id === state.scanId) || null;
  const all = scanItemList(scan);
  const busy = !!scan && LIVE.includes(scan.status);
  const count = scan ? scan.item_count || all.length : 0;
  document.querySelector("#preview-wrap .toolbar").hidden = !scan;
  $("selbar").hidden = !scan;
  const grid = $("shot-grid");
  if (!scan) {
    $("load-more").parentElement.hidden = true;
    grid.dataset.key = "";
    grid.innerHTML = emptyHtml("Nothing to preview", "Paste a link on the Queue page and click Scan. Its pictures appear here as they are found.", "picture", `<button type="button" class="btn" data-act="go-queue">Go to Queue</button>`);
    return;
  }
  const sub = $("preview-sub");
  const range = scan.range && !scan.range.startsWith("1-") ? `, files ${scan.range}` : "";
  sub.textContent = scan.status === "error" ? "This scan failed." : `${busy ? "Scanning. " : ""}${plural(count, "file")} from ${scan.extractor || hostOf(scan.url)}${range}`;
  $("retry-scan").hidden = !ISSUES.includes(scan.status);
  $("load-more").parentElement.hidden = busy || !count;
  $("clear-preview").disabled = scan.status === "stopping";
  const items = visibleItems(scan);
  const n = state.selected.size;
  const shown = items.filter((it) => state.selected.has(it.index)).length;
  $("select-all").checked = items.length > 0 && shown === items.length;
  $("select-all").indeterminate = shown > 0 && shown < items.length;
  $("select-all").disabled = !items.length;
  $("sel-count").textContent = n ? `${n.toLocaleString()} selected` : items.length < all.length ? `Select these ${items.length}` : "Select all";
  $("select-none").hidden = !n;
  $("invert-sel").hidden = !n;
  $("download-all").disabled = !all.length;
  $("download-all").textContent = all.length ? `Download all ${all.length.toLocaleString()}` : "Download all";
  $("download-selected").disabled = !n;
  $("download-selected").textContent = n ? `Download ${n.toLocaleString()}` : "Download selected";
  if (!items.length) {
    grid.dataset.key = "";
    grid.innerHTML = scan.status === "error"
      ? emptyHtml("This scan failed", scan.error || "Try again in a while.", "picture")
      : all.length
        ? emptyHtml("Nothing matches", "Try another word or filter.", "search")
        : busy || count
          ? emptyHtml("Looking for pictures", "They appear here as they are found.", "picture")
          : emptyHtml("No pictures at this link", "Check the link, or try the album's own page.", "picture");
    return;
  }
  const key = `${scan.id}:${state.kind}:${$("preview-search").value.trim()}`;
  if (grid.dataset.key !== key) {
    grid.dataset.key = key;
    grid.innerHTML = items.map(shotHtml).join("");
    return;
  }
  // Same list as before: add what's new at the end and leave the rest alone.
  const have = grid.children.length;
  if (items.length > have) grid.insertAdjacentHTML("beforeend", items.slice(have).map(shotHtml).join(""));
  paintSelection();
}

function paintSelection() {
  for (const el of $("shot-grid").children) {
    const on = state.selected.has(Number(el.dataset.index));
    if (el.classList.contains("is-on") === on) continue;
    el.classList.toggle("is-on", on);
    el.setAttribute("aria-pressed", on);
  }
}

const pulling = new Set();
async function pullScanItems(force = false) {
  const scan = currentScan();
  if (!scan || pulling.has(scan.id)) return;
  let existing = state.scanItems[scan.id] || [];
  if (existing.length > (scan.item_count || 0)) {
    // The scan was started again and is listing from scratch.
    existing = state.scanItems[scan.id] = [];
    if (state.scanId === scan.id) {
      state.selected = new Set();
      state.lastIndex = null;
    }
    $("shot-grid").dataset.key = "";
    force = true;
  }
  if (!force && existing.length >= (scan.item_count || 0)) return;
  pulling.add(scan.id);
  try {
    const after = force || !existing.length ? -1 : existing[existing.length - 1].index;
    const fresh = (await api(`/api/jobs/${scan.id}/items?after=${after}`)).items || [];
    state.scanItems[scan.id] = after < 0 ? fresh : existing.concat(fresh);
    if (state.view === "preview") renderPreview();
  } catch {
    /* the next update asks again */
  } finally {
    pulling.delete(scan.id);
  }
}

/* Lists of pictures are the heaviest thing kept here. Only the open one is needed. */
function dropOldScans() {
  for (const id of Object.keys(state.scanItems)) {
    if (id !== state.scanId && state.view !== "preview") delete state.scanItems[id];
  }
}

/* ---------- sites ---------- */
function renderSites() {
  const items = state.sites;
  const searching = $("site-search").value.trim();
  $("sites-meta").textContent = !state.sitesTotal
    ? ""
    : items.length < state.sitesTotal
      ? `Showing ${items.length} of ${state.sitesTotal.toLocaleString()} kinds of link`
      : plural(state.sitesTotal, "kind of link", "kinds of link");
  $("sites-grid").innerHTML = items.length
    ? items
        .map((s) => {
          const [site, ...rest] = String(s.label || s.category || "").split(":");
          return `<button type="button" class="site-card" data-example="${escapeHtml(s.example || "")}"><strong>${escapeHtml(site)}</strong>${rest.length ? `<em>${escapeHtml(rest.join(" "))}</em>` : ""}<span>${escapeHtml(s.example || "")}</span></button>`;
        })
        .join("")
    : searching
      ? emptyHtml("No site by that name", "Paste the link on the Queue page anyway. Many sites work without being listed.", "search")
      : emptyHtml("The list isn't ready yet", "It takes a few seconds the first time.", "globe", `<button type="button" class="btn" data-act="sites-again">Try again</button>`);
}

async function loadSites(q = "") {
  const data = await attempt(() => api(`/api/sites?q=${encodeURIComponent(q)}`));
  if (!data || q !== $("site-search").value) return;
  state.sites = data.sites || [];
  state.sitesTotal = data.count || state.sites.length;
  renderSites();
}

/* ---------- library ---------- */
const LIBRARY_PAGE = 120;
let libraryTurn = 0;
let libraryBusy = false;

function libraryHtml(file) {
  const ratio = file.kind === "video" && !file.w ? 1.6 : shape(file.w, file.h);
  return `<button type="button" class="shot" style="--r:${ratio}" data-lib title="${escapeHtml(file.rel)}"><img src="${escapeHtml(thumbSrc(file.path, file.mtime))}" alt="${escapeHtml(file.name)}" loading="lazy" decoding="async" data-ph="${escapeHtml(file.ext || file.kind)}" />${
    file.kind === "video" ? `<span class="play">${ICO.play}</span>` : ""
  }<span class="note${file.kind === "gif" ? " stay" : ""}">${file.kind === "gif" ? "GIF" : fmtBytes(file.size)}</span><span class="cap">${escapeHtml(file.name)}</span><span class="peek" data-act="lib-open" title="Show in folder">${ICO.folder}</span></button>`;
}

async function loadLibrary({ more = false, fresh = false } = {}) {
  if (more && (libraryBusy || state.libraryFiles.length >= state.libraryTotal)) return;
  const turn = ++libraryTurn;
  libraryBusy = true;
  const params = new URLSearchParams({
    limit: LIBRARY_PAGE,
    offset: more ? state.libraryFiles.length : 0,
    kind: state.libraryKind,
    sort: $("library-sort").value,
    q: $("library-search").value.trim(),
  });
  if (fresh) params.set("fresh", "1");
  const data = await attempt(() => api(`/api/library?${params}`));
  if (turn !== libraryTurn) return;
  libraryBusy = false;
  if (!data) return;
  const grid = $("library-grid");
  const files = data.files || [];
  state.libraryTotal = data.total || 0;
  $("library-count").textContent = data.total ? `${plural(data.total, "file")}, ${fmtBytes(data.size)}` : "";
  if (more) {
    state.libraryFiles = state.libraryFiles.concat(files);
    grid.insertAdjacentHTML("beforeend", files.map(libraryHtml).join(""));
  } else {
    const same = files.length === state.libraryFiles.length && files.every((f, i) => f.path === state.libraryFiles[i].path && f.mtime === state.libraryFiles[i].mtime);
    state.libraryFiles = files;
    if (!files.length) {
      const filtered = $("library-search").value.trim() || state.libraryKind !== "all";
      grid.innerHTML = filtered
        ? emptyHtml("Nothing matches", "Try another word or filter.", "search")
        : emptyHtml("No saved files yet", "Pictures and videos you download are shown here.", "picture", `<button type="button" class="btn" data-act="go-queue">Go to Queue</button>`);
    } else if (!same || !grid.querySelector(".shot")) {
      grid.innerHTML = files.map(libraryHtml).join("");
    }
  }
  // A tall window can show the whole first page with room to spare.
  requestAnimationFrame(() => {
    if (state.view === "library" && $("library-end").getBoundingClientRect().top < innerHeight + 600) loadLibrary({ more: true });
  });
}

let renderTimer = 0;
function render() {
  renderCounts();
  renderDisk();
  if (state.view === "queue" || state.view === "history") renderJobs();
  if (state.view === "preview") renderPreview();
  // Library and Sites paint themselves when their own data changes.
}
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = requestAnimationFrame(() => {
    renderTimer = 0;
    render();
  });
}

const accounts = { sites: [], active: null, available: true, seen: 0, retry: "", timer: 0, open: "" };

const NEED = { required: "Required", often: "Often needed", optional: "Optional" };
const NEED_RANK = { required: 0, often: 1, optional: 2, "": 3 };

function accountRow(site) {
  const when = site.when ? new Date(site.when * 1000).toLocaleDateString() : "";
  const status = site.signed_in ? `Signed in${when ? ` on ${when}` : ""}` : "Not signed in";
  const busy = accounts.active && accounts.active.site === site.id;
  const buttons = [];
  if (site.signed_in) buttons.push(`<button type="button" class="btn small" data-acct="out" data-site="${escapeHtml(site.id)}">Sign out</button>`);
  if (site.how === "key") {
    if (!site.signed_in) buttons.push(`<button type="button" class="btn small" data-acct="form" data-site="${escapeHtml(site.id)}">Add</button>`);
  } else if (!site.signed_in || site.how === "browser") {
    buttons.push(`<button type="button" class="btn small" data-acct="in" data-site="${escapeHtml(site.id)}" ${accounts.active ? "disabled" : ""}>${busy ? "Signing in" : site.signed_in ? "Sign in again" : "Sign in"}</button>`);
  }
  if (site.token && !site.signed_in) buttons.unshift(`<button type="button" class="btn small" data-acct="form" data-site="${escapeHtml(site.id)}">Use a token</button>`);
  const fields = site.fields.length ? site.fields : site.token ? [{ name: site.token, label: "Refresh token" }] : [];
  const form = accounts.open === site.id
    ? `<div class="account-form" data-site="${escapeHtml(site.id)}">${fields
        .map((f) => `<label>${escapeHtml(f.label)}<input type="password" autocomplete="off" spellcheck="false" data-field="${escapeHtml(f.name)}" /></label>`)
        .join("")}<button type="button" class="btn small primary" data-acct="save" data-site="${escapeHtml(site.id)}">Save</button></div>`
    : "";
  return `<div class="account${site.signed_in ? " is-in" : ""}" data-name="${escapeHtml(site.name.toLowerCase())}">
    <div class="account-main"><strong>${escapeHtml(site.name)}${site.need ? ` <em class="need need-${site.need}">${NEED[site.need]}</em>` : ""}</strong><span>${escapeHtml(status)}</span></div>
    <div class="account-acts">${buttons.join("")}</div>${form}
  </div>`;
}

function renderAccounts() {
  const list = $("accounts-list");
  if (!list) return;
  const term = $("accounts-search").value.trim().toLowerCase();
  const rows = accounts.sites
    .filter((s) => !term || s.name.toLowerCase().includes(term))
    .sort((a, b) => Number(b.signed_in) - Number(a.signed_in) || NEED_RANK[a.need] - NEED_RANK[b.need]);
  list.innerHTML = rows.map(accountRow).join("") || `<p class="hint">No site by that name. Add it below, under Another site.</p>`;
  $("accounts-open").disabled = !!accounts.active;
  $("accounts-note").textContent = accounts.active ? `Finish signing in to ${accounts.active.name} in its window.` : "";
}

function takeAccounts(data) {
  accounts.sites = data.sites || [];
  accounts.active = data.active || null;
  accounts.available = !!data.available;
  const last = data.last;
  if (last && last.at > accounts.seen) {
    if (accounts.seen) {
      toast(last.message, last.ok ? "ok" : "warn");
      if (last.ok && accounts.retry) {
        const id = accounts.retry;
        accounts.retry = "";
        api(`/api/jobs/${id}/retry`, { method: "POST" }).catch(() => {});
      }
    }
    accounts.seen = last.at;
  }
  renderAccounts();
  clearTimeout(accounts.timer);
  if (accounts.active) accounts.timer = setTimeout(loadAccounts, 1200);
}

async function loadAccounts() {
  try {
    takeAccounts(await api("/api/accounts"));
  } catch (err) {
    toast(err.message, "critical");
  }
}

async function startSignIn(site, jobId = "", url = "") {
  accounts.seen = accounts.seen || 1;
  accounts.retry = jobId;
  takeAccounts(await api("/api/accounts/sign-in", { method: "POST", body: JSON.stringify({ site, url }) }));
}

function bindAccounts() {
  $("accounts-search").addEventListener("input", renderAccounts);
  $("accounts-open").addEventListener("click", async () => {
    const url = $("accounts-url").value.trim();
    if (!url) return;
    try {
      await startSignIn("", "", url);
      $("accounts-url").value = "";
    } catch (err) {
      toast(err.message, "critical");
    }
  });
  $("accounts-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-acct]");
    if (!btn) return;
    const site = btn.dataset.site;
    const act = btn.dataset.acct;
    try {
      if (act === "in") await startSignIn(site);
      if (act === "out") takeAccounts(await api("/api/accounts/sign-out", { method: "POST", body: JSON.stringify({ site }) }));
      if (act === "form") {
        accounts.open = accounts.open === site ? "" : site;
        renderAccounts();
      }
      if (act === "save") {
        const values = {};
        btn.closest(".account-form").querySelectorAll("input").forEach((input) => { values[input.dataset.field] = input.value; });
        accounts.open = "";
        takeAccounts(await api("/api/accounts/keys", { method: "POST", body: JSON.stringify({ site, values }) }));
        toast("Saved.", "ok");
      }
    } catch (err) {
      toast(err.message, "critical");
    }
  });
  loadAccounts();
}

/* ---------- settings ---------- */
const FIELDS = {
  "set-output": ["output_dir", ""],
  "set-cookies-file": ["cookies_file", ""],
  "set-cookies-browser": ["cookies_browser", ""],
  "set-dir-preset": ["directory_preset", "site_author"],
  "set-name-preset": ["filename_preset", "original"],
  "set-dir-custom": ["directory_custom", ""],
  "set-name-custom": ["filename_custom", ""],
  "set-archive": ["use_archive", false],
  "set-skip": ["skip_existing", false],
  "set-meta": ["write_metadata", false],
  "set-tags": ["write_tags", false],
  "set-filter": ["filter_mode", "all"],
  "set-min-width": ["min_width", 0],
  "set-active": ["max_active", 3],
  "set-scan-limit": ["scan_limit", 240],
  "set-sleep": ["sleep_request", 0],
  "set-rate": ["rate", ""],
  "set-retries": ["retries", 4],
  "set-ugoira": ["convert_ugoira", "mp4"],
  "set-warn": ["warn_free_gb", 0],
  "set-min-free": ["min_free_gb", 0],
  "set-proxy": ["proxy", ""],
};

function readSettings() {
  const body = {};
  for (const [id, [key, fallback]] of Object.entries(FIELDS)) {
    const el = $(id);
    if (el.type === "checkbox") body[key] = el.checked;
    else if (el.type === "number") body[key] = el.value === "" ? fallback : Number(el.value);
    else body[key] = el.value;
  }
  return body;
}

function fillSettings(cfg) {
  state.settings = cfg;
  for (const [id, [key, fallback]] of Object.entries(FIELDS)) {
    const el = $(id);
    if (el.type === "checkbox") el.checked = !!cfg[key];
    else el.value = cfg[key] ?? fallback;
  }
  const terms = $("terms-modal");
  if (cfg.accepted_terms) terms.close();
  else if (!terms.open) terms.showModal();
  syncSettings();
}

function syncSettings() {
  $("custom-fields").hidden = $("set-dir-preset").value !== "custom" && $("set-name-preset").value !== "custom";
  $("set-dir-custom").parentElement.hidden = $("set-dir-preset").value !== "custom";
  $("set-name-custom").parentElement.hidden = $("set-name-preset").value !== "custom";
  const now = readSettings();
  $("save-bar").hidden = !Object.values(FIELDS).some(([key, fallback]) => String(now[key]) !== String(state.settings[key] ?? fallback));
}

function countPasted(raw) {
  const parts = String(raw || "")
    .split(/\s+/)
    .flatMap((token) => token.split(/[,;]+(?=https?:\/\/)/i))
    .map((part) => part.trim().replace(/[,;]+$/, ""))
    .filter(Boolean);
  const urls = [];
  let invalid = 0;
  const seen = new Set();
  for (const part of parts) {
    if (!/^https?:\/\/\S+$/i.test(part)) {
      invalid += 1;
      continue;
    }
    if (seen.has(part)) continue;
    seen.add(part);
    urls.push(part);
  }
  return { urls, invalid };
}

function refreshUrlCount() {
  const el = $("url-count");
  const { urls, invalid } = countPasted($("url").value);
  $("clear-urls").hidden = !$("url").value && !$("range").value;
  el.classList.toggle("warn", urls.length > 80);
  if (!urls.length && !invalid) {
    el.textContent = "Scan shows an album's pictures so you can choose. Grab downloads all of them.";
    return;
  }
  const bits = [plural(urls.length, "link")];
  if (invalid) bits.push(invalid === 1 ? "1 word isn't a link and will be left out" : `${invalid} words aren't links and will be left out`);
  if (urls.length > 80) bits.push(`the first 80 are sent, and ${urls.length - 80} stay here for next time`);
  el.textContent = `${bits.join(", ")}.`;
}

function addLinks(text, note) {
  const box = $("url");
  box.value = [box.value.trim(), text.trim()].filter(Boolean).join("\n");
  setView("queue");
  refreshUrlCount();
  box.focus();
  box.scrollTop = box.scrollHeight;
  if (note) toast(note);
}

async function sendUrls(kind) {
  if (state.sending) return;
  const url = $("url").value.trim();
  if (!url) {
    toast("Paste a link first.", "warn");
    $("url").focus();
    return;
  }
  state.sending = true;
  $("grab-btn").disabled = true;
  $("scan-btn").disabled = true;
  await attempt(async () => {
    const created = await post(kind === "scan" ? "/api/scan" : "/api/grab", { url, range: $("range").value.trim() });
    const list = created.jobs || [created];
    const fresh = list.filter((j) => !j.already);
    const rest = created.rest || [];
    (created.notes || []).forEach((note) => toast(note, "warn"));
    // Leave anything that wasn't queued in the box so it isn't lost.
    $("url").value = rest.join("\n");
    refreshUrlCount();
    if (rest.length) toast(`${plural(rest.length, "link")} left in the box. Send again when you're ready.`, "warn");
    if (!fresh.length) {
      toast(list.length === 1 ? "That link is already in the queue." : "Those links are already in the queue.", "warn");
      return;
    }
    if (kind === "scan") {
      selectScan(fresh[0].id);
      if (fresh.length > 1) toast(`${fresh.length} scans started. Choose an album at the top of Preview.`);
      setView("preview");
    } else {
      setView("queue");
    }
  });
  state.sending = false;
  $("grab-btn").disabled = false;
  $("scan-btn").disabled = false;
}

/* ---------- lightbox ---------- */
const box = { items: [], at: 0, turn: 0 };

function openLightbox(items, index) {
  box.items = items;
  if (!$("lightbox").open) $("lightbox").showModal();
  showAt(index || 0);
}

function closeLightbox() {
  if ($("lightbox").open) $("lightbox").close();
}

function setReal(on, event) {
  const stage = $("lightbox-stage");
  const img = $("lightbox-img");
  if (on && img.naturalWidth <= stage.clientWidth && img.naturalHeight <= stage.clientHeight) on = false;
  const rect = img.getBoundingClientRect();
  const fx = event ? (event.clientX - rect.left) / rect.width : 0.5;
  const fy = event ? (event.clientY - rect.top) / rect.height : 0.5;
  stage.classList.toggle("is-real", on);
  if (on) {
    stage.scrollLeft = fx * img.offsetWidth - stage.clientWidth / 2;
    stage.scrollTop = fy * img.offsetHeight - stage.clientHeight / 2;
  }
}

function showAt(index) {
  const { items } = box;
  if (!items.length) return closeLightbox();
  box.at = (index + items.length) % items.length;
  const turn = ++box.turn;
  const item = items[box.at];
  const img = $("lightbox-img");
  const video = $("lightbox-video");
  setReal(false);
  $("lightbox-lost").hidden = true;
  $("lightbox-at").textContent = items.length > 1 ? `${(box.at + 1).toLocaleString()} of ${items.length.toLocaleString()}` : "";
  $("lightbox-cap").textContent = item.cap || "";
  $("lightbox-cap").title = item.cap || "";
  $("lightbox-show").hidden = !item.path;
  $("lightbox-bin").hidden = !item.path || !item.library;
  $("lightbox-prev").hidden = $("lightbox-next").hidden = items.length < 2;
  paintPick();
  if (item.video) {
    img.hidden = true;
    img.removeAttribute("src");
    video.hidden = false;
    video.src = item.src;
    video.play().catch(() => {});
    return;
  }
  video.pause();
  video.hidden = true;
  video.removeAttribute("src");
  img.hidden = false;
  img.alt = item.cap || "";
  // The small copy is already here, so it stands in until the real one is ready.
  if (item.thumb) img.src = item.thumb;
  const full = new Image();
  full.src = item.src;
  full.decode().then(
    () => {
      if (turn !== box.turn) return;
      img.src = item.src;
      // Have the neighbours ready, so stepping through is instant.
      for (const step of [1, -1]) {
        const near = items[(box.at + step + items.length) % items.length];
        if (near && !near.video) new Image().src = near.src;
      }
    },
    () => {
      if (turn !== box.turn || (item.thumb && img.naturalWidth)) return;
      img.hidden = true;
      $("lightbox-lost").hidden = false;
    }
  );
}

function paintPick() {
  const item = box.items[box.at];
  const pick = $("lightbox-pick");
  pick.hidden = !item || item.index == null;
  if (!pick.hidden) pick.textContent = state.selected.has(item.index) ? "Selected" : "Select";
  pick.classList.toggle("primary", !pick.hidden && state.selected.has(item.index));
  pick.classList.toggle("quiet", !pick.classList.contains("primary"));
}

function togglePick() {
  const item = box.items[box.at];
  if (!item || item.index == null) return;
  if (!state.selected.delete(item.index)) state.selected.add(item.index);
  paintPick();
  renderPreview();
}

const savedPicture = (file, library) => ({
  src: `/api/library/file?p=${encodeURIComponent(file.path)}`,
  thumb: file.kind === "video" ? "" : thumbSrc(file.path, file.mtime),
  cap: `${file.name}  ·  ${fmtBytes(file.size)}`,
  video: file.kind === "video",
  path: file.path,
  library,
});

function peekAt(index) {
  const items = visibleItems(currentScan()).filter((it) => !it.child && (it.thumb || it.url));
  const at = items.findIndex((it) => it.index === index);
  if (at < 0) return toast("This is an album inside the album. Download it to see its pictures.", "warn");
  openLightbox(
    items.map((it) => {
      const full = ["image", "gif"].includes(it.kind) && it.url && !String(it.url).startsWith("ytdl:");
      return {
        index: it.index,
        src: full ? `${thumbSrc(it.url)}&full=1` : thumbSrc(it.thumb || it.url),
        thumb: it.thumb ? thumbSrc(it.thumb) : "",
        cap: `${it.filename}${it.extension ? `.${it.extension}` : ""}${it.width && it.height ? `  ·  ${it.width} × ${it.height}` : ""}`,
      };
    }),
    at
  );
}

/* ---------- actions ---------- */
const jobActions = {
  stop: (id) => post(`/api/jobs/${id}/stop`),
  retry: async (id) => {
    const job = jobById(id);
    await post(`/api/jobs/${id}/retry`);
    toast(job && job.status === "done" ? "Checking for new pictures." : "Trying again.");
  },
  "sign-in": (id, btn) => startSignIn(btn.dataset.site, id),
  open: (id) => post("/api/open", { path: (jobById(id) || {}).output_path || "" }),
  view: async (id) => {
    const files = (await api(`/api/jobs/${id}/files`)).files || [];
    if (!files.length) return toast("Those files aren't there any more.", "warn");
    openLightbox(files.map((file) => savedPicture(file, false)), 0);
  },
  preview: (id) => {
    selectScan(id);
    setView("preview");
  },
  log: async (id) => {
    if (state.logs[id]) delete state.logs[id];
    else state.logs[id] = (await api(`/api/jobs/${id}/log`)).log || [];
    renderJobs();
  },
  copy: async (id) => {
    await copyText((jobById(id) || {}).url || "");
    toast("Link copied.");
  },
  remove: async (id) => {
    const job = jobById(id);
    if (!job) return;
    const files = job.kind !== "scan" && job.files_count;
    const answer = await askConfirm({
      title: "Remove this from the list?",
      copy: files ? "The saved files stay on your disk unless you tick the box." : "",
      ok: "Remove",
      option: files ? "Also move its files to the Recycle Bin" : "",
    });
    if (!answer.yes) return;
    const result = await api(`/api/jobs/${id}${answer.extra ? "?files=true" : ""}`, { method: "DELETE" });
    delete state.logs[id];
    delete state.scanItems[id];
    if (state.scanId === id) selectScan("");
    await reloadJobs();
    if (result.recycled) toast(`${plural(result.recycled, "file")} moved to the Recycle Bin.`);
  },
};

async function downloadIndices(indices) {
  const scan = currentScan();
  if (!scan) return;
  const known = new Set(scanItemList(scan).map((it) => it.index));
  indices = indices.filter((i) => known.has(i));
  if (!indices.length) return;
  $("download-selected").disabled = true;
  $("download-all").disabled = true;
  await attempt(async () => {
    await post(`/api/scans/${scan.id}/download`, { indices });
    toast(`${plural(indices.length, "file")} added to the queue.`);
    setView("queue");
  });
  if (state.view === "preview") renderPreview();
}

async function clearPreview() {
  const scan = currentScan();
  if (!scan) return;
  if (LIVE.includes(scan.status)) {
    try {
      await post(`/api/jobs/${scan.id}/stop`);
      // The scan can't be removed until the downloader has let go of it.
      for (let i = 0; i < 40; i += 1) {
        const job = await api(`/api/jobs/${scan.id}`);
        if (TERMINAL.includes(job.status)) break;
        await new Promise((r) => setTimeout(r, 200));
      }
    } catch {}
  }
  await attempt(async () => {
    await api(`/api/jobs/${scan.id}`, { method: "DELETE" });
    delete state.scanItems[scan.id];
    selectScan("");
    await reloadJobs();
    pullScanItems();
  });
}

async function browse(kind, input) {
  input.disabled = true;
  const data = await attempt(() => post("/api/pick", { kind, initial: input.value || "" }));
  input.disabled = false;
  if (data && data.path) {
    input.value = data.path;
    syncSettings();
  }
}

async function binCurrent() {
  const item = box.items[box.at];
  if (!item || !item.library) return;
  const answer = await askConfirm({ title: "Move this file to the Recycle Bin?", copy: "You can bring it back from there.", ok: "Move" });
  if (!answer.yes) return;
  await attempt(async () => {
    await post("/api/library/remove", { paths: [item.path] });
    const at = state.libraryFiles.findIndex((f) => f.path === item.path);
    if (at >= 0) {
      state.libraryFiles.splice(at, 1);
      state.libraryTotal -= 1;
      $("library-grid").children[at].remove();
      $("library-count").textContent = plural(state.libraryTotal, "file");
    }
    box.items = box.items.filter((other) => other !== item);
    if (box.items.length) showAt(Math.min(box.at, box.items.length - 1));
    else {
      closeLightbox();
      loadLibrary();
    }
  });
}

const segment = (host, attr, pick) => {
  $(host).addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    for (const other of $(host).children) other.classList.toggle("is-on", other === btn);
    pick(btn.dataset[attr]);
  });
};

function wire() {
  const click = (id, work) => $(id).addEventListener("click", work);
  document.querySelectorAll(".tab").forEach((btn) => btn.addEventListener("click", () => setView(btn.dataset.view)));
  click("now", () => setView("queue"));
  for (const btn of $("layout-switch").children) btn.classList.toggle("is-on", btn.dataset.layout === state.layout);
  segment("layout-switch", "layout", (layout) => {
    state.layout = layout;
    localStorage.setItem("stillheart-layout", layout);
    renderJobs();
  });
  segment("history-pills", "status", (status) => {
    state.historyStatus = status;
    renderJobs();
  });
  segment("kind-pills", "kind", (kind) => {
    state.kind = kind;
    renderPreview();
  });
  segment("library-pills", "kind", (kind) => {
    state.libraryKind = kind;
    loadLibrary();
  });
  $("jobs").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (btn && jobActions[btn.dataset.act]) attempt(() => jobActions[btn.dataset.act](btn.dataset.id, btn));
  });
  document.addEventListener("click", (e) => {
    const act = (e.target.closest("[data-act]") || { dataset: {} }).dataset.act;
    if (act === "go-queue") {
      setView("queue");
      $("url").focus();
    }
    if (act === "sites-again") loadSites("");
  });

  click("grab-btn", () => sendUrls("download"));
  click("scan-btn", () => sendUrls("scan"));
  click("clear-urls", () => {
    $("url").value = "";
    $("range").value = "";
    refreshUrlCount();
    $("url").focus();
  });
  $("url").addEventListener("input", refreshUrlCount);
  $("range").addEventListener("input", refreshUrlCount);
  $("composer").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey || e.target === $("range"))) return;
    e.preventDefault();
    sendUrls(e.shiftKey ? "scan" : "download");
  });
  click("import-urls", () => $("url-file").click());
  $("url-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    e.target.value = "";
    addLinks(text);
  });
  const openFolder = () => attempt(() => post("/api/open", { path: "" }));
  click("open-folder", openFolder);
  click("stop-all", async () => {
    const n = activeJobs().length;
    if (!n) return;
    const answer = await askConfirm({ title: n === 1 ? "Stop this download?" : `Stop all ${n}?`, copy: "Files already saved stay on your disk.", ok: "Stop" });
    if (answer.yes) attempt(() => post("/api/jobs/stop-all"));
  });
  click("retry-all", async () => {
    let n = 0;
    for (const job of issueJobs()) {
      try {
        await post(`/api/jobs/${job.id}/retry`);
        n += 1;
      } catch {}
    }
    toast(n ? `Trying ${plural(n, "job")} again.` : "Nothing could be tried again.", n ? "ok" : "warn");
  });
  click("clear-history", async () => {
    const answer = await askConfirm({
      title: "Clear history?",
      copy: "The saved files stay on your disk unless you tick the box.",
      ok: "Clear",
      option: "Also move the files to the Recycle Bin",
    });
    if (!answer.yes) return;
    await attempt(async () => {
      const result = await post(`/api/history/clear${answer.extra ? "?files=true" : ""}`);
      await reloadJobs();
      if (result.recycled) toast(`${plural(result.recycled, "file")} moved to the Recycle Bin.`);
    });
  });
  $("job-search").addEventListener("input", () => {
    state.jobQuery = $("job-search").value;
    renderJobs();
  });

  /* preview */
  $("preview-scan").addEventListener("change", () => {
    selectScan($("preview-scan").value);
    pullScanItems();
    renderPreview();
  });
  $("preview-search").addEventListener("input", renderPreview);
  click("select-none", () => {
    state.selected.clear();
    state.lastIndex = null;
    renderPreview();
  });
  $("select-all").addEventListener("change", () => {
    const on = $("select-all").checked;
    visibleItems(currentScan()).forEach((it) => (on ? state.selected.add(it.index) : state.selected.delete(it.index)));
    renderPreview();
  });
  click("invert-sel", () => {
    visibleItems(currentScan()).forEach((it) => {
      if (!state.selected.delete(it.index)) state.selected.add(it.index);
    });
    renderPreview();
  });
  click("load-more", () => {
    const scan = currentScan();
    if (scan) attempt(() => post(`/api/scans/${scan.id}/more`));
  });
  click("clear-preview", clearPreview);
  click("download-selected", () => downloadIndices([...state.selected]));
  click("download-all", () => downloadIndices(scanItemList(currentScan()).map((it) => it.index)));
  click("retry-scan", () => {
    const scan = currentScan();
    if (!scan) return;
    attempt(async () => {
      await post(`/api/jobs/${scan.id}/retry`);
      state.scanItems[scan.id] = [];
      state.selected = new Set();
      $("shot-grid").dataset.key = "";
    });
  });
  $("shot-grid").addEventListener("click", (e) => {
    const shot = e.target.closest(".shot");
    if (!shot) return;
    const index = Number(shot.dataset.index);
    if (e.target.closest("[data-act='peek']")) return peekAt(index);
    if (e.shiftKey && state.lastIndex != null) {
      const items = visibleItems(currentScan());
      const ends = [state.lastIndex, index].map((i) => items.findIndex((it) => it.index === i));
      if (ends[0] >= 0 && ends[1] >= 0) {
        for (let i = Math.min(...ends); i <= Math.max(...ends); i += 1) state.selected.add(items[i].index);
      }
    } else if (!state.selected.delete(index)) state.selected.add(index);
    state.lastIndex = index;
    renderPreview();
  });
  $("shot-grid").addEventListener("dblclick", (e) => {
    const shot = e.target.closest(".shot");
    if (shot && !e.target.closest("[data-act='peek']")) peekAt(Number(shot.dataset.index));
  });

  /* library */
  let libraryTimer = 0;
  $("library-search").addEventListener("input", () => {
    clearTimeout(libraryTimer);
    libraryTimer = setTimeout(loadLibrary, 140);
  });
  $("library-sort").addEventListener("change", () => loadLibrary());
  click("library-refresh", () => loadLibrary({ fresh: true }));
  $("library-grid").addEventListener("click", (e) => {
    const shot = e.target.closest(".shot");
    if (!shot) return;
    const at = [...$("library-grid").children].indexOf(shot);
    const file = state.libraryFiles[at];
    if (!file) return;
    if (e.target.closest("[data-act='lib-open']")) attempt(() => post("/api/open", { path: file.path }));
    else openLightbox(state.libraryFiles.map((f) => savedPicture(f, true)), at);
  });
  new IntersectionObserver((seen) => {
    if (seen.some((entry) => entry.isIntersecting) && state.view === "library") loadLibrary({ more: true });
  }, { root: $("work-body"), rootMargin: "900px" }).observe($("library-end"));
  $("work-body").addEventListener("scroll", () => {
    const down = $("work-body").scrollTop > 60;
    document.querySelectorAll(".selbar").forEach((bar) => bar.classList.toggle("is-stuck", down));
  }, { passive: true });

  /* sites */
  let siteTimer = 0;
  $("site-search").addEventListener("input", () => {
    clearTimeout(siteTimer);
    siteTimer = setTimeout(() => loadSites($("site-search").value), 180);
  });
  $("sites-grid").addEventListener("click", (e) => {
    const card = e.target.closest(".site-card");
    if (!card) return;
    const example = card.dataset.example;
    if (!example) return toast("There is no example for this one.", "warn");
    addLinks(countPasted($("url").value).urls.includes(example) ? "" : example, "Example added. Change it to the link you want.");
  });

  /* settings */
  $("settings-form").addEventListener("input", syncSettings);
  $("settings-form").addEventListener("change", syncSettings);
  $("settings-form").addEventListener("submit", (e) => {
    e.preventDefault();
    attempt(async () => {
      fillSettings(await api("/api/settings", { method: "PUT", body: JSON.stringify(readSettings()) }));
      toast("Settings saved.");
    });
  });
  click("discard-settings", () => fillSettings(state.settings));
  click("pick-output", () => browse("folder", $("set-output")));
  click("pick-cookies", () => browse("file", $("set-cookies-file")));
  const engineWork = async (button, busy, work) => {
    button.disabled = true;
    $("engine-msg").textContent = busy;
    const text = await attempt(work);
    $("engine-msg").textContent = text || "";
    button.disabled = false;
  };
  click("check-engine", () =>
    engineWork($("check-engine"), "Checking…", async () => {
      applyEngine(await post("/api/engine/check"));
      return "";
    })
  );
  click("update-engine", () =>
    engineWork($("update-engine"), "Updating. This can take a minute.", async () => {
      await post("/api/engine/update");
      state.health = await api("/api/health");
      renderHealth();
      toast("The downloader is up to date.");
      return "";
    })
  );
  click("accept-terms", () =>
    attempt(async () => fillSettings(await api("/api/settings", { method: "PUT", body: JSON.stringify({ accepted_terms: true }) })))
  );
  $("terms-modal").addEventListener("cancel", (e) => e.preventDefault());

  /* dialogs and pictures */
  click("confirm-ok", () => $("confirm-modal").close("yes"));
  click("confirm-cancel", () => $("confirm-modal").close(""));
  $("confirm-modal").addEventListener("mousedown", (e) => {
    if (e.target === $("confirm-modal")) {
      const r = $("confirm-modal").getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $("confirm-modal").close("");
    }
  });
  click("lightbox-close", closeLightbox);
  click("lightbox-prev", () => showAt(box.at - 1));
  click("lightbox-next", () => showAt(box.at + 1));
  click("lightbox-pick", togglePick);
  click("lightbox-show", () => attempt(() => post("/api/open", { path: box.items[box.at].path })));
  click("lightbox-bin", binCurrent);
  $("lightbox-img").addEventListener("click", (e) => setReal(!$("lightbox-stage").classList.contains("is-real"), e));
  $("lightbox-stage").addEventListener("click", (e) => {
    if (e.target === $("lightbox-stage") && !$("lightbox-stage").classList.contains("is-real")) closeLightbox();
  });
  $("lightbox").addEventListener("close", () => {
    box.turn += 1;
    box.items = [];
    const video = $("lightbox-video");
    video.pause();
    video.removeAttribute("src");
    video.load();
    $("lightbox-img").removeAttribute("src");
  });

  /* dropping and pasting links */
  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth += 1;
    $("drop").hidden = false;
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $("drop").hidden = true;
  });
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $("drop").hidden = true;
    const text = [e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain")];
    for (const file of e.dataTransfer.files || []) {
      if (file.size > 2_000_000) continue;
      if (!/\.(txt|lst|url|csv)$/i.test(file.name) && !String(file.type || "").startsWith("text/")) continue;
      try {
        text.push(await file.text());
      } catch {}
    }
    const joined = text.map((part) => part.trim()).filter(Boolean).join("\n");
    if (joined) addLinks(joined);
    else toast("Drop links, or a text file with links in it.", "warn");
  });
  document.addEventListener("paste", (e) => {
    if (e.target.closest("input, textarea, dialog")) return;
    const text = e.clipboardData.getData("text/plain");
    if (countPasted(text).urls.length) {
      e.preventDefault();
      addLinks(text);
    }
  });

  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.id || img.dataset.ph == null) return;
    img.outerHTML = placeholder(img.dataset.ph);
  }, true);
  document.addEventListener("load", (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.dataset.shape != null) {
      img.closest(".shot").style.setProperty("--r", shape(img.naturalWidth, img.naturalHeight));
    }
  }, true);

  document.addEventListener("keydown", (e) => {
    const typing = e.target.closest && e.target.closest("input, textarea, select");
    if ($("lightbox").open) {
      if ($("confirm-modal").open || e.target.closest("video")) return;
      if (e.key === "ArrowLeft") showAt(box.at - 1);
      else if (e.key === "ArrowRight") showAt(box.at + 1);
      else if (e.key === " " && !e.target.closest("button")) {
        e.preventDefault();
        togglePick();
      } else if (e.key === "Delete") binCurrent();
      return;
    }
    if (document.querySelector("dialog[open]") || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (/^[1-6]$/.test(key)) {
      e.preventDefault();
      setView(VIEWS[key - 1]);
    } else if (key === "o") {
      e.preventDefault();
      openFolder();
    } else if (key === "f") {
      const find = { queue: "job-search", history: "job-search", preview: "preview-search", library: "library-search", sites: "site-search", settings: "accounts-search" }[state.view];
      e.preventDefault();
      $(find).focus();
      $(find).select();
    } else if (key === "a" && state.view === "preview" && !typing) {
      e.preventDefault();
      visibleItems(currentScan()).forEach((it) => state.selected.add(it.index));
      renderPreview();
    }
  });
}

/* ---------- live updates ---------- */
function tellFinished(before, changed) {
  const newly = (job, status) => job.status === status && before.has(job.id) && before.get(job.id) !== status;
  const scans = changed.filter((j) => j.kind === "scan" && newly(j, "done") && j.item_count);
  const saved = changed.filter((j) => j.kind !== "scan" && newly(j, "done"));
  const failed = changed.filter((j) => newly(j, "error") || (j.kind !== "scan" && newly(j, "partial")));
  if (scans.length && state.view !== "preview") {
    // Don't take the preview away from a selection the user is building.
    if (!state.selected.size) selectScan(scans[0].id);
    toast(scans.length === 1 ? `${jobTitle(scans[0])}: ${plural(scans[0].item_count, "picture")} found.` : `${scans.length} scans finished.`);
  }
  if (saved.length === 1) {
    const [job] = saved;
    const n = (job.progress || {}).saved || 0;
    toast(n ? `${jobTitle(job)}: ${plural(n, "file")} saved.` : `${jobTitle(job)}: nothing new to save.`);
  } else if (saved.length) toast(`${saved.length} downloads finished.`);
  if (failed.length === 1) toast(`${jobTitle(failed[0])}: ${failed[0].error || "this didn't finish."}`, failed[0].status === "error" ? "critical" : "warn");
  else if (failed.length) toast(`${failed.length} jobs need a look. They are in History.`, "critical");
  if (saved.length && state.view === "library" && $("work-body").scrollTop < 200) loadLibrary();
}

let eventSource = null;
function connectEvents() {
  if (eventSource) eventSource.close();
  const es = new EventSource("/api/events");
  eventSource = es;
  es.addEventListener("disk", (ev) => {
    const blocked = !!(state.disk && state.disk.blocked);
    state.disk = JSON.parse(ev.data);
    renderDisk();
    if (blocked !== !!state.disk.blocked) scheduleRender();
  });
  es.onmessage = (ev) => {
    const data = JSON.parse(ev.data);
    const before = new Map(state.jobs.map((j) => [j.id, j.status]));
    // Only the jobs that changed are sent. The rest are already here.
    const known = new Map(state.jobs.map((j) => [j.id, j]));
    for (const job of data.jobs) known.set(job.id, job);
    state.jobs = data.ids.map((id) => known.get(id)).filter(Boolean);
    state.disk = data.disk || state.disk;
    if (state.view === "preview") pullScanItems();
    else dropOldScans();
    tellFinished(before, data.jobs);
    scheduleRender();
  };
  es.onerror = () => {
    setTimeout(() => {
      if (eventSource === es) connectEvents();
    }, 2500);
  };
}

async function boot() {
  $("toasts").setAttribute("popover", "manual");
  wire();
  refreshUrlCount();
  await attempt(async () => {
    const [health, data] = await Promise.all([api("/api/health"), api("/api/jobs")]);
    state.health = health;
    state.disk = health.disk;
    state.jobs = data.jobs || [];
    fillSettings(health.settings || {});
    renderHealth();
  });
  setView("queue");
  bindAccounts();
  connectEvents();
  setTimeout(async () => {
    try {
      state.health = await api("/api/health");
      renderHealth();
    } catch {}
  }, 2500);
}

boot();
