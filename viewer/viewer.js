import * as pdfjsLib from "../lib/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  "lib/pdf.worker.min.mjs",
);

const statusEl = document.getElementById("status");
const pagesEl = document.getElementById("pages");
const sentIndexEl = document.getElementById("sentIndex");
const sentTotalEl = document.getElementById("sentTotal");
const progressBar = document.getElementById("progressBar");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const topbarEl = document.querySelector(".topbar");
const colorPickerEl = document.getElementById("highlightColor");

const RENDER_SCALE = 1.4;
const SENTENCE_END = /[^.!?…]+[.!?…]+(?=\s|$)|[^.!?…]+$/g;
const LINE_TOLERANCE = 4;

let sentences = [];
let currentIndex = -1;
let activeHighlightEls = [];

init();
syncHeaderHeight();
initColorPicker();

function syncHeaderHeight() {
  const apply = () => {
    document.documentElement.style.setProperty(
      "--header-h",
      topbarEl.offsetHeight + "px",
    );
  };
  apply();
  new ResizeObserver(apply).observe(topbarEl);
}

function initColorPicker() {
  const saved = localStorage.getItem("sn_highlight_color");
  const initial = saved || colorPickerEl.value;
  colorPickerEl.value = initial;
  applyHighlightColor(initial);

  colorPickerEl.addEventListener("input", (e) => {
    applyHighlightColor(e.target.value);
    localStorage.setItem("sn_highlight_color", e.target.value);
  });
}

function applyHighlightColor(hex) {
  document.documentElement.style.setProperty(
    "--highlight",
    hexToRgba(hex, 0.65),
  );
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

async function init() {
  const params = new URLSearchParams(location.search);
  const fileUrl = params.get("file");

  if (!fileUrl) {
    showError("PDF ფაილის მისამართი ვერ მოიძებნა.");
    return;
  }

  try {
    const bytes = await fetchAsBytes(fileUrl);
    const pdfDoc = await pdfjsLib.getDocument({ data: bytes }).promise;

    const allEntries = [];

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const entries = await renderPage(pdfDoc, pageNum);
      allEntries.push(...entries);
    }

    sentences = buildSentences(allEntries);
    sentTotalEl.textContent = String(sentences.length);

    if (sentences.length === 0) {
      showError(
        "დოკუმენტში ტექსტი ვერ მოიძებნა (შესაძლოა სკანირებული / სურათებიანი PDF იყოს).",
      );
    }
  } catch (err) {
    console.error(err);
    showError("დოკუმენტის გახსნა ვერ მოხერხდა: " + err.message);
  }
}

async function fetchAsBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("ვერ ჩამოიტვირთა ფაილი (" + res.status + ")");
  return new Uint8Array(await res.arrayBuffer());
}

async function renderPage(pdfDoc, pageNum) {
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: RENDER_SCALE });

  const pageWrap = document.createElement("div");
  pageWrap.className = "page";
  pageWrap.style.width = viewport.width + "px";
  pageWrap.style.height = viewport.height + "px";

  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext("2d");

  await page.render({ canvasContext: ctx, viewport }).promise;

  const textLayerDiv = document.createElement("div");
  textLayerDiv.className = "textLayer";

  const textContent = await page.getTextContent();
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: textContent,
    container: textLayerDiv,
    viewport,
  });
  await textLayer.render();

  const pageLabel = document.createElement("div");
  pageLabel.className = "page-number";
  pageLabel.textContent = `გვერდი ${pageNum} / ${pdfDoc.numPages}`;

  pageWrap.append(canvas, textLayerDiv, pageLabel);
  pagesEl.appendChild(pageWrap);

  const spans = textLayer.textDivs;
  const strs = textLayer.textContentItemsStr;
  const items = textContent.items;

  return spans.map((span, i) => {
    const item = items[i];
    return {
      span,
      text: strs[i] ?? "",
      page: pageNum,
      hasEOL: item?.hasEOL ?? false,
      y: item?.transform ? item.transform[5] : 0,
      height: item?.height || 10,
    };
  });
}

function buildSentences(entries) {
  let fullText = "";
  const positioned = [];
  let prev = null;

  for (const entry of entries) {
    if (entry.text.trim().length === 0 && !entry.hasEOL) continue;

    if (
      prev &&
      startsForcedBreak(prev, entry) &&
      !/[.!?…]\s*$/.test(fullText)
    ) {
      fullText = fullText.replace(/\s+$/, "") + ". ";
    }

    const start = fullText.length;
    fullText += entry.text;
    const end = fullText.length;
    fullText += " ";

    if (entry.text.trim().length > 0) {
      positioned.push({ span: entry.span, start, end });
    }
    prev = entry;
  }

  const result = [];
  for (const match of fullText.matchAll(SENTENCE_END)) {
    const text = match[0].trim();
    if (!text) continue;

    const start = match.index;
    const end = start + match[0].length;

    const spans = positioned
      .filter((p) => p.start < end && p.end > start)
      .map((p) => p.span);

    if (spans.length > 0) {
      result.push({ text, spans });
    }
  }
  return result;
}

function startsForcedBreak(prev, cur) {
  if (cur.page !== prev.page) return true;
  if (!prev.hasEOL) return false;

  const lineGap = Math.abs(prev.y - cur.y);
  const normalGap = Math.max(prev.height, cur.height) * 2.2;
  if (lineGap > normalGap) return true;

  const sizeDiff = Math.abs(prev.height - cur.height);
  if (sizeDiff > Math.min(prev.height, cur.height) * 0.3) return true;

  return false;
}

function groupSpansIntoLineRects(spans) {
  const groups = [];

  for (const span of spans) {
    const pageEl = span.closest(".page");
    if (!pageEl) continue;

    const left = span.offsetLeft;
    const top = span.offsetTop;
    const right = left + span.offsetWidth;
    const bottom = top + span.offsetHeight;

    let group = groups.find(
      (g) => g.pageEl === pageEl && Math.abs(g.top - top) < LINE_TOLERANCE,
    );

    if (!group) {
      group = { pageEl, left, top, right, bottom };
      groups.push(group);
    } else {
      group.left = Math.min(group.left, left);
      group.top = Math.min(group.top, top);
      group.right = Math.max(group.right, right);
      group.bottom = Math.max(group.bottom, bottom);
    }
  }

  return groups;
}

function clearHighlight() {
  for (const el of activeHighlightEls) el.remove();
  activeHighlightEls = [];
}

function paintHighlight(spans) {
  const lineRects = groupSpansIntoLineRects(spans);

  for (const rect of lineRects) {
    const el = document.createElement("div");
    el.className = "sentence-highlight";
    el.style.left = rect.left - 2 + "px";
    el.style.top = rect.top - 1 + "px";
    el.style.width = rect.right - rect.left + 4 + "px";
    el.style.height = rect.bottom - rect.top + 2 + "px";
    rect.pageEl.appendChild(el);
    activeHighlightEls.push(el);
  }
}

function highlightSentence(index) {
  if (sentences.length === 0) return;
  index = Math.max(0, Math.min(index, sentences.length - 1));

  clearHighlight();

  currentIndex = index;
  const sentence = sentences[currentIndex];
  paintHighlight(sentence.spans);

  sentence.spans[0].scrollIntoView({ behavior: "smooth", block: "center" });

  sentIndexEl.textContent = String(currentIndex + 1);
  progressBar.style.width = ((currentIndex + 1) / sentences.length) * 100 + "%";
}

function goNext() {
  highlightSentence(currentIndex + 1);
}

function goPrev() {
  highlightSentence(currentIndex - 1);
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  e.preventDefault();
  if (e.shiftKey) goPrev();
  else goNext();
});

prevBtn.addEventListener("click", goPrev);
nextBtn.addEventListener("click", goNext);

function showError(message) {
  statusEl.hidden = false;
  statusEl.innerHTML = `<div class="error-box">${escapeHtml(message)}</div>`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
