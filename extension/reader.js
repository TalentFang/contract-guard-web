/* global chrome */
// 扩展内置阅读页：本地 pdf.js 提取文本（带页码）→ 提交审查；接收侧边栏消息跳页并高亮 quote。
import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';
import {
  getCurrentDoc, setCurrentDoc, setCurrentJobId, getCurrentJobId, getSettings,
} from './lib/config.js';
import { createJobFromText } from './lib/api.js';
import { findNormalized } from './lib/normalize.js';
import { track, trackAsync, trackVisitOnce } from './lib/analytics.js';

// pdf.js 本地资源（全部打包在扩展内，无 CDN / 远程代码）。
pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
const CMAP_URL = chrome.runtime.getURL('vendor/pdfjs/cmaps/');
const FONT_URL = chrome.runtime.getURL('vendor/pdfjs/standard_fonts/');

const PAGE_SCALE = 1.4;

const els = {
  pages: document.getElementById('pages'),
  empty: document.getElementById('emptyState'),
  chooseBtn: document.getElementById('chooseBtn'),
  resubmitBtn: document.getElementById('resubmitBtn'),
  sidebarBtn: document.getElementById('sidebarBtn'),
  fileInput: document.getElementById('fileInput'),
  status: document.getElementById('status'),
  jobBadge: document.getElementById('jobBadge'),
  dropOverlay: document.getElementById('dropOverlay'),
  toast: document.getElementById('toast'),
};

// 页面状态：每页保存 DOM 与文本层节点，供高亮定位使用。
const state = {
  filename: '',
  blocks: [],
  pageEls: new Map(), // page_no -> { pageEl, textLayer }
  currentJobId: '',
  busy: false,
  pendingFocus: null,
};

let toastTimer = null;
function showToast(msg, ms = 2600) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

function setStatus(msg) {
  els.status.textContent = msg;
}

function updateJobBadge() {
  if (state.currentJobId) {
    els.jobBadge.hidden = false;
    els.jobBadge.textContent = `当前任务：${state.currentJobId}`;
  } else {
    els.jobBadge.hidden = true;
  }
}

// ---------- PDF 解析与渲染 ----------

function createPageShell(pageNo) {
  const pageEl = document.createElement('div');
  pageEl.className = 'page';
  pageEl.dataset.pageNo = String(pageNo);
  pageEl.id = `page-${pageNo}`;
  const label = document.createElement('div');
  label.className = 'page-label';
  label.textContent = `第 ${pageNo} 页`;
  const textLayer = document.createElement('div');
  textLayer.className = 'text-layer';
  const highlightLayer = document.createElement('div');
  highlightLayer.className = 'highlight-layer';
  pageEl.append(label, textLayer, highlightLayer);
  els.pages.appendChild(pageEl);
  state.pageEls.set(pageNo, { pageEl, textLayer, highlightLayer });
  return { pageEl, textLayer, highlightLayer };
}

// 文本层单个 span 按 pdf.js 变换矩阵定位，并横向缩放到实际文本宽度。
function layoutTextItem(span, transform, viewport, item) {
  const tx = viewport.transform
    ? pdfjsLib.Util.transform(viewport.transform, transform)
    : transform;
  const fontHeight = Math.hypot(tx[2], tx[3]) || 12;
  span.style.left = `${tx[4]}px`;
  span.style.top = `${tx[5] - fontHeight}px`;
  span.style.fontSize = `${fontHeight}px`;
  span.style.height = `${fontHeight}px`;
  span.textContent = item.str;
  return { targetWidth: (item.width || 0) * viewport.scale, fontHeight };
}

async function renderPdf(file) {
  if (state.busy) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    setStatus('扩展阅读页仅支持 PDF；图片或扫描件请使用网页端上传。');
    showToast('请选择 PDF 文件');
    return;
  }
  state.busy = true;
  els.chooseBtn.disabled = true;
  els.empty.hidden = true;
  setStatus('正在本地解析 PDF，请稍候…');
  try {
    const buffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: FONT_URL,
      isEvalSupported: false,
      useWorkerFetch: false,
      disableFontFace: false,
    });
    const pdf = await loadingTask.promise;

    // 重置页面区域
    els.pages.innerHTML = '';
    state.pageEls.clear();
    state.blocks = [];
    state.filename = file.name || '未命名合同';
    state.currentJobId = '';
    await setCurrentJobId('');

    const blocks = [];
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      setStatus(`正在解析第 ${pageNo} / ${pdf.numPages} 页…`);
      const page = await pdf.getPage(pageNo);
      const viewport = page.getViewport({ scale: PAGE_SCALE });
      const { pageEl, textLayer } = createPageShell(pageNo);

      // 渲染 PDF 页面到 canvas
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      pageEl.insertBefore(canvas, textLayer);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;

      // 提取文本并构建透明文本层
      const content = await page.getTextContent();
      const items = (content.items || []).filter((it) => typeof it.str === 'string' && it.str.length > 0);
      const spans = [];
      for (const item of items) {
        const span = document.createElement('span');
        span.className = 'pdf-text';
        const { targetWidth } = layoutTextItem(span, item.transform, viewport, item);
        textLayer.appendChild(span);
        // 追加后再测量真实宽度，用 scaleX 对齐 PDF 中的文本宽度，便于高亮框贴合。
        const actualWidth = span.getBoundingClientRect().width;
        if (targetWidth > 0 && actualWidth > 0) {
          span.style.transform = `scaleX(${targetWidth / actualWidth})`;
        }
        spans.push(span);
      }
      // PDF 字体常把汉字映射为康熙部首等兼容字符；做 NFKC 归一化后再上传，
      // 便于后端/本地规则按正常汉字匹配，同时保留页码与原文顺序。
      const text = items.map((it) => it.str).join('').normalize('NFKC').trim();
      blocks.push({ page_no: pageNo, text });
    }

    const textPages = blocks.filter((b) => b.text.length > 0).length;
    if (textPages === 0) {
      setStatus('未从 PDF 提取到文本（可能是扫描件）。请使用网页端上传图片/扫描 PDF 进行 OCR。');
      showToast('未提取到文本，请改用网页端上传', 4000);
      els.resubmitBtn.disabled = true;
      return;
    }

    state.blocks = blocks;
    await setCurrentDoc({ filename: state.filename, blocks, page_count: pdf.numPages });
    updateJobBadge();
    setStatus(`已本地提取 ${pdf.numPages} 页文本（${state.filename}），正在提交审查…`);

    // 自动提交审查任务
    await submitReview();
  } catch (err) {
    console.error('[reader] parse failed', err);
    setStatus(`解析 PDF 失败：${err.message || err}`);
    showToast('PDF 解析失败，请确认文件未损坏');
  } finally {
    state.busy = false;
    els.chooseBtn.disabled = false;
  }
}

// 恢复上次已提取的文本（不依赖原 PDF 文件），用于页面重开后仍可定位高亮。
function renderRestoredText(doc) {
  els.pages.innerHTML = '';
  state.pageEls.clear();
  state.filename = doc.filename || '未命名合同';
  state.blocks = doc.blocks || [];
  if (!state.blocks.length) {
    els.empty.hidden = false;
    return;
  }
  els.empty.hidden = true;
  for (const block of state.blocks) {
    const pageNo = Number(block.page_no) || 1;
    const { pageEl, textLayer, highlightLayer } = createPageShell(pageNo);
    pageEl.classList.add('text-page');
    textLayer.style.position = 'static';
    textLayer.style.pointerEvents = 'auto';
    textLayer.className = 'text-view';
    const lines = String(block.text || '').split(/\n+/);
    for (const line of lines) {
      const div = document.createElement('div');
      div.className = 'text-line';
      div.textContent = line;
      textLayer.appendChild(div);
    }
    // 文本视图不需要高亮层占位以外的东西，但保留结构统一
    highlightLayer.remove();
    state.pageEls.get(pageNo).highlightLayer = pageEl;
  }
  els.resubmitBtn.disabled = false;
  setStatus(`已恢复上次提取的文本（${state.filename}）。重新选择 PDF 可再次提取；点击“重新提交审查”可重新提交。`);
}

// ---------- 提交审查 ----------

async function submitReview() {
  if (!state.blocks.length) {
    showToast('请先选择 PDF 提取文本');
    return;
  }
  const settings = await getSettings();
  els.resubmitBtn.disabled = true;
  try {
    await trackAsync('upload_start', { channel: 'extension-reader', mock: settings.mockMode });
    const payload = { blocks: state.blocks, filename: state.filename };
    const res = await createJobFromText(payload);
    state.currentJobId = res.job_id;
    await setCurrentJobId(res.job_id);
    updateJobBadge();
    setStatus(`已提交审查（任务 ${res.job_id}）。请在侧边栏查看风险清单，点击条目可跳页高亮。`);
    showToast('已提交审查，请打开侧边栏查看结果');
  } catch (err) {
    if (err.status === 401) {
      setStatus('尚未配对登录：请在侧边栏输入网页端生成的配对码，然后点击“重新提交审查”。');
    } else {
      setStatus(`提交失败：${err.message}`);
    }
    showToast('提交失败，请查看状态栏提示', 3200);
  } finally {
    els.resubmitBtn.disabled = false;
  }
}

// ---------- 高亮与跳页 ----------

function collectTextNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent.length > 0) nodes.push(node);
    node = walker.nextNode();
  }
  return nodes;
}

// 把拼接文本中的绝对偏移转换为（文本节点, 节点内偏移）
function locateOffset(nodes, offset) {
  let acc = 0;
  for (const node of nodes) {
    const len = node.textContent.length;
    if (offset <= acc + len) {
      return { node, offset: Math.max(0, offset - acc) };
    }
    acc += len;
  }
  const last = nodes[nodes.length - 1];
  return last ? { node: last, offset: last.textContent.length } : null;
}

function clearHighlights() {
  document.querySelectorAll('.highlight-box').forEach((el) => el.remove());
  document.querySelectorAll('.page.flash').forEach((el) => el.classList.remove('flash'));
}

// 在指定页按归一化文本查找 quote，命中则绘制高亮框并返回 true
function highlightOnPage(pageNo, quote) {
  const entry = state.pageEls.get(pageNo);
  if (!entry) return false;
  const { pageEl, textLayer } = entry;
  const layerRoot = textLayer;
  const nodes = collectTextNodes(layerRoot);
  if (!nodes.length) return false;
  const raw = nodes.map((n) => n.textContent).join('');
  const match = findNormalized(raw, quote);
  if (!match) return false;

  const startPos = locateOffset(nodes, match.start);
  const endPos = locateOffset(nodes, match.end);
  if (!startPos || !endPos) return false;
  const range = document.createRange();
  try {
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
  } catch {
    return false;
  }
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  const host = entry.highlightLayer || pageEl;
  const hostRect = host.getBoundingClientRect();
  for (const rect of rects) {
    const box = document.createElement('div');
    box.className = 'highlight-box';
    box.style.left = `${rect.left - hostRect.left}px`;
    box.style.top = `${rect.top - hostRect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    host.appendChild(box);
  }
  // 页面滚入视野并闪烁提示
  pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  pageEl.classList.add('flash');
  return true;
}

async function focusRisk(quote, pageNoHint) {
  const text = String(quote || '').trim();
  if (!text) {
    showToast('该风险条目没有可定位的原文摘录');
    return false;
  }
  // 页面还在渲染时暂存，渲染完成后自动执行
  if (state.busy) {
    state.pendingFocus = { quote: text, pageNo: Number(pageNoHint) || 0 };
    return true;
  }
  clearHighlights();
  const hinted = Number(pageNoHint) || 0;
  const pageNos = Array.from(state.pageEls.keys()).sort((a, b) => a - b);
  const order = hinted && pageNos.includes(hinted)
    ? [hinted, ...pageNos.filter((n) => n !== hinted)]
    : pageNos;
  for (const pageNo of order) {
    if (highlightOnPage(pageNo, text)) {
      showToast(`已定位到第 ${pageNo} 页原文`);
      return true;
    }
  }
  // 未匹配到原文：回退到页码跳转
  if (hinted && state.pageEls.has(hinted)) {
    const pageEl = state.pageEls.get(hinted).pageEl;
    pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    pageEl.classList.add('flash');
    showToast(`未精确定位到摘录，已跳转到第 ${hinted} 页`);
  } else {
    showToast('未在当前文档中定位到该原文摘录');
  }
  return false;
}

// ---------- 事件绑定 ----------

els.chooseBtn.addEventListener('click', () => els.fileInput.click());
els.resubmitBtn.addEventListener('click', () => submitReview());
els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (file) renderPdf(file);
  els.fileInput.value = '';
});
els.sidebarBtn.addEventListener('click', async () => {
  try {
    const win = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: win.id });
  } catch {
    showToast('请点击浏览器工具栏的扩展图标打开侧边栏');
  }
});

// 拖拽上传
let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth += 1;
  els.dropOverlay.hidden = false;
});
document.addEventListener('dragover', (e) => {
  e.preventDefault();
});
document.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.hidden = true;
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.hidden = true;
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) renderPdf(file);
});

// 接收侧边栏的跳转/高亮消息
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'FOCUS_RISK') {
    focusRisk(msg.quote, msg.page_no).then((ok) => sendResponse({ ok }));
    return true; // 异步响应
  }
  return undefined;
});

// 启动：恢复上次文档与任务状态
async function init() {
  trackVisitOnce();
  try {
    // 记录当前阅读页标签页 ID，便于侧边栏聚焦（无需 tabs 权限）。
    const tab = await chrome.tabs.getCurrent();
    if (tab && tab.id !== undefined) {
      await chrome.storage.session.set({ cg_reader_tab: tab.id });
    }
    const doc = await getCurrentDoc();
    if (doc && Array.isArray(doc.blocks) && doc.blocks.length) {
      renderRestoredText(doc);
    }
    state.currentJobId = await getCurrentJobId();
    updateJobBadge();
    if (doc && doc.blocks && doc.blocks.length && state.currentJobId) {
      setStatus(`当前任务 ${state.currentJobId}。可继续在侧边栏查看报告，或重新选择 PDF。`);
    }
  } catch (err) {
    console.warn('[reader] init failed', err);
  }
}

init();
