import {
  captureFromPage,
  encodeAsciiJsonHeader,
  enrichCapture,
  filenameFromResponse,
  formatBytes,
  isPdfBytes,
  matchDownloadedPdf,
  readActivePage,
  webUrl,
} from './metadata.js';

const ui = Object.fromEntries([
  'connection', 'settings-toggle', 'settings', 'port', 'token', 'settings-save', 'capture',
  'source', 'pdf-status', 'pdf-picker-btn', 'pdf-file', 'title', 'citation', 'collection',
  'save', 'feedback', 'open-wren',
].map((id) => [id, document.getElementById(id)]));

const defaultPort = 1289;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_IN_PAGE_FETCH_BYTES = 50 * 1024 * 1024;
let settings = { port: defaultPort, token: '' };
let activeTabId = null;
let pageScriptable = false;
let capture;
let connected = false;
let connecting = true;
let saving = false;
let saved = false;
let titleEdited = false;
let pdfState = 'loading'; // 'loading' | 'ready' | 'download' | 'missing'
// pdfAsset:
//   { kind: 'bytes', bytes: Uint8Array, pdfUrl?: string, filename: string, pageCount?: number }
// | { kind: 'file', filePath: string, fileSize?: number, pdfUrl?: string, filename: string, pageCount?: number, ownedDownloadId?: number }
let pdfAsset = null;
let downloadCandidateUrl = null;
let pdfParsedOnServer = false;
let prepareRunId = 0;
let preparePromise = null;
const ownedDownloadIds = new Set();

const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;

async function request(path, body, timeout = 5000) {
  const headers = { 'X-Wren-Token': settings.token, Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`http://127.0.0.1:${settings.port}${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      const details = response.status === 400 ? await response.json().catch(() => undefined) : undefined;
      const userMessage = typeof details?.error === 'string' ? details.error.trim() : '';
      throw Object.assign(new Error('Wren API request failed'), { status: response.status, userMessage });
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function requestBinary(path, bytes, extraHeaders = {}, timeout = 30000) {
  const headers = {
    'X-Wren-Token': settings.token,
    Accept: 'application/json',
    'Content-Type': 'application/pdf',
    ...extraHeaders,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`http://127.0.0.1:${settings.port}${path}`, {
      method: 'POST',
      headers,
      body: bytes,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      const details = response.status === 400 || response.status === 413
        ? await response.json().catch(() => undefined)
        : undefined;
      const userMessage = typeof details?.error === 'string' ? details.error.trim() : '';
      throw Object.assign(new Error('Wren API request failed'), { status: response.status, userMessage });
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function showConnection(state, label) {
  ui.connection.textContent = label;
  ui.connection.dataset.state = state;
}

function showPdfStatus(state, label, showPicker = false) {
  pdfState = state;
  ui['pdf-status'].textContent = label;
  ui['pdf-status'].dataset.state = state;
  ui['pdf-picker-btn'].hidden = !showPicker || saved;
  updateControls();
}

function showFeedback(message, state = 'info') {
  ui.feedback.textContent = message;
  ui.feedback.dataset.state = state;
  ui.feedback.hidden = !message;
}

function updateControls() {
  ui['settings-toggle'].disabled = connecting || saving;
  ui['settings-save'].disabled = connecting || saving;
  ui['pdf-picker-btn'].disabled = connecting || saving || saved;
  ui.save.disabled = !connected || connecting || saving || saved || !ui.title.value.trim();
  ui.title.disabled = saving || saved;
  ui.collection.disabled = !connected || connecting || saving || saved;
  ui.capture.setAttribute('aria-busy', String(saving));

  if (saving) {
    ui.save.textContent = pdfAsset || downloadCandidateUrl || pdfState === 'loading'
      ? 'Saving PDF…'
      : 'Saving…';
  } else if (saved) {
    ui.save.textContent = pdfAsset || downloadCandidateUrl ? 'PDF Saved' : 'Saved';
  } else if (pdfAsset || pdfState === 'loading') {
    ui.save.textContent = 'Save PDF to Wren';
  } else if (downloadCandidateUrl) {
    ui.save.textContent = 'Download & Save PDF';
  } else {
    ui.save.textContent = 'Save link only';
  }
}

function showSettings(open) {
  ui.settings.hidden = !open;
  ui.capture.hidden = open || !capture;
  ui['settings-toggle'].setAttribute('aria-expanded', String(open));
}

function showCitation() {
  if (!capture) return;
  const { draft, fallbackTitle } = capture;
  if (!titleEdited) {
    ui.title.value = draft.title ?? fallbackTitle;
  }
  ui.source.textContent = new URL(draft.url).hostname;
  if (ui.source instanceof HTMLAnchorElement) ui.source.href = draft.url;
  ui.citation.textContent = [
    draft.authors.join(', '),
    draft.publicationTitle,
    draft.date,
    draft.doi || (draft.arxivId ? `arXiv:${draft.arxivId}` : ''),
  ].filter(Boolean).join(' · ');
  ui.citation.hidden = !ui.citation.textContent;
  updateControls();
}

function pdfReadyLabel(asset) {
  const parts = [asset.kind === 'file' ? 'Downloaded PDF ready' : 'PDF ready'];
  const byteLength = asset.kind === 'bytes' ? asset.bytes.byteLength : asset.fileSize;
  const size = formatBytes(byteLength);
  if (size) parts.push(size);
  if (Number.isInteger(asset.pageCount) && asset.pageCount > 0) {
    parts.push(`${asset.pageCount} ${asset.pageCount === 1 ? 'page' : 'pages'}`);
  }
  return parts.join(' · ');
}

function showCollections(collections) {
  if (!Array.isArray(collections)) throw new Error('Invalid collections response');
  const previous = ui.collection.value;
  const byId = new Map(collections
    .filter((item) => Number.isSafeInteger(item?.id) && typeof item.name === 'string')
    .map((item) => [item.id, item]));
  const options = [...byId.values()].map((item) => {
    const names = [item.name];
    const visited = new Set([item.id]);
    let parent = byId.get(item.parentId);
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id);
      names.unshift(parent.name);
      parent = byId.get(parent.parentId);
    }
    return new Option(names.join(' / '), String(item.id));
  });
  options.sort((left, right) => left.text.localeCompare(right.text));
  ui.collection.replaceChildren(new Option('Library', ''), ...options);
  ui.collection.value = options.some((option) => option.value === previous) ? previous : '';
}

async function captureActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null || !webUrl(tab.url)) return undefined;
  activeTabId = tab.id;
  let page;
  try {
    [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readActivePage });
    pageScriptable = Boolean(page);
  } catch {
    // Restricted tabs (Chrome's PDF viewer or Google Scholar PDF Reader) cannot be scripted directly.
    pageScriptable = false;
  }
  return captureFromPage(page, tab);
}

// Executed inside the active tab for same-origin PDFs so requests inherit the page's Cloudflare/WAF clearance.
async function fetchPdfInsideTab(url, maxBytes) {
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      cache: 'force-cache',
      headers: { Accept: 'application/pdf,*/*;q=0.8' },
    });
    if (!response.ok) return null;
    const len = Number(response.headers.get('content-length'));
    if (Number.isFinite(len) && len > maxBytes) return null;
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') && !contentType.includes('pdf')) return null;

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 5 || buffer.byteLength > maxBytes) return null;
    const bytes = new Uint8Array(buffer);
    const limit = Math.min(bytes.length - 4, 1024);
    let isPdf = false;
    for (let i = 0; i < limit; i += 1) {
      if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
        isPdf = true;
        break;
      }
    }
    if (!isPdf) return null;

    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return {
      base64: btoa(binary),
      finalUrl: response.url || url,
      disposition: response.headers.get('content-disposition') || '',
    };
  } catch {
    return null;
  }
}

function decodeBase64Bytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function fetchPdfInPageContext(url) {
  if (!pageScriptable || activeTabId == null || !capture?.draft?.url) return null;
  try {
    if (new URL(url).origin !== new URL(capture.draft.url).origin) return null;
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: fetchPdfInsideTab,
      args: [url, MAX_IN_PAGE_FETCH_BYTES],
    });
    if (!result?.base64) return null;
    const bytes = decodeBase64Bytes(result.base64);
    if (!isPdfBytes(bytes)) return null;
    const fakeResponse = { headers: new Headers(result.disposition ? { 'content-disposition': result.disposition } : {}) };
    return {
      kind: 'bytes',
      bytes,
      pdfUrl: result.finalUrl || url,
      filename: filenameFromResponse(fakeResponse, result.finalUrl || url),
    };
  } catch {
    return null;
  }
}

async function fetchPdfCandidate(url, timeout = 20000) {
  // 1. Try extension fetch with force-cache (instant hit if Chrome already cached the PDF tab).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      cache: 'force-cache',
      headers: { Accept: 'application/pdf,*/*;q=0.8' },
      signal: controller.signal,
    });
    if (response.ok) {
      const lengthHeader = Number(response.headers.get('content-length'));
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if ((!Number.isFinite(lengthHeader) || lengthHeader <= MAX_PDF_BYTES)
        && (!contentType.includes('text/html') || contentType.includes('pdf'))) {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > 0 && buffer.byteLength <= MAX_PDF_BYTES) {
          const bytes = new Uint8Array(buffer);
          if (isPdfBytes(bytes)) {
            const finalUrl = response.url || url;
            return {
              kind: 'bytes',
              bytes,
              pdfUrl: finalUrl,
              filename: filenameFromResponse(response, finalUrl),
            };
          }
        }
      }
    }
  } catch {
    // Fall through to in-page fetch below.
  } finally {
    clearTimeout(timer);
  }

  // 2. If the active tab is a scriptable HTML page on the same origin, fetch from inside the page context.
  return fetchPdfInPageContext(url);
}

async function fetchFirstValidPdf(candidates, runId) {
  const seen = new Set();
  for (const url of candidates) {
    if (runId !== prepareRunId) return null;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const asset = await fetchPdfCandidate(url);
    if (asset) return asset;
  }
  return null;
}

async function findRecentChromeDownload() {
  if (!chrome.downloads?.search || !capture) return null;
  try {
    const items = await chrome.downloads.search({
      state: 'complete',
      exists: true,
      orderBy: ['-endTime'],
      limit: 15,
    });
    const match = matchDownloadedPdf(items, capture);
    if (!match?.filename) return null;
    const baseName = match.filename.split(/[/\\]/).at(-1) || 'paper.pdf';
    return {
      kind: 'file',
      filePath: match.filename,
      fileSize: match.fileSize > 0 ? match.fileSize : undefined,
      pdfUrl: webUrl(match.finalUrl || match.url)?.href,
      filename: baseName,
    };
  } catch {
    return null;
  }
}

function downloadViaChrome(url, timeoutMs = 45000) {
  if (!chrome.downloads?.download) {
    return Promise.reject(new Error('Chrome downloads permission is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    let downloadId = null;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
    };

    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = async (id) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const [item] = await chrome.downloads.search({ id });
        if (!item?.filename) {
          reject(new Error('Chrome did not report the downloaded PDF path.'));
          return;
        }
        resolve({
          id,
          filePath: item.filename,
          fileSize: item.fileSize > 0 ? item.fileSize : undefined,
          filename: item.filename.split(/[/\\]/).at(-1) || 'paper.pdf',
          pdfUrl: webUrl(item.finalUrl || item.url)?.href || url,
        });
      } catch {
        reject(new Error('Could not read the downloaded PDF from Chrome.'));
      }
    };

    const onChanged = (delta) => {
      if (downloadId == null || delta.id !== downloadId) return;
      if (delta.state?.current === 'complete') {
        succeed(downloadId);
      } else if (delta.state?.current === 'interrupted') {
        fail('Chrome could not download the PDF from this site.');
      }
    };

    const timer = setTimeout(() => {
      if (downloadId != null) chrome.downloads.cancel(downloadId).catch(() => {});
      fail('PDF download timed out.');
    }, timeoutMs);

    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.download({
      url,
      saveAs: false,
      conflictAction: 'uniquify',
    }).then(async (id) => {
      downloadId = id;
      ownedDownloadIds.add(id);
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === 'complete') {
        succeed(id);
      } else if (item?.state === 'interrupted') {
        fail('Chrome could not download the PDF from this site.');
      }
    }).catch(() => {
      fail('Chrome could not start the PDF download.');
    });
  });
}

async function cleanupOwnedDownload(id) {
  if (id == null || !chrome.downloads) return;
  try {
    await chrome.downloads.removeFile(id);
  } catch {
    // Ignore if already removed
  }
  try {
    await chrome.downloads.erase({ id });
  } catch {
    // Ignore
  }
  ownedDownloadIds.delete(id);
}

function needsMetadataParsing(draft) {
  return !capture?.hasStructuredTitle
    || !draft.authors?.length
    || !draft.date
    || !draft.abstract
    || !draft.publicationTitle
    || !draft.doi;
}

async function parsePdfWithWren(asset, sourceUrl, runId) {
  if (!connected) return;
  showPdfStatus('loading', 'Parsing PDF metadata…', false);
  try {
    let parsed;
    if (asset.kind === 'bytes') {
      const headers = sourceUrl ? { 'X-Wren-Source-Url': sourceUrl } : {};
      parsed = await requestBinary('/api/v1/parse-pdf', asset.bytes, headers, 15000);
    } else {
      parsed = await request('/api/v1/parse-pdf-file', {
        filePath: asset.filePath,
        sourceUrl,
      }, 15000);
    }
    if (runId !== prepareRunId) return;
    pdfParsedOnServer = true;
    if (Number.isInteger(parsed?.pageCount) && parsed.pageCount > 0) {
      asset.pageCount = parsed.pageCount;
    }
    if (capture) {
      const overwriteFallbackTitle = !capture.hasStructuredTitle || capture.isDirectPdf;
      capture.draft = enrichCapture(capture.draft, parsed, { overwriteFallbackTitle });
      if (parsed?.title) capture.hasStructuredTitle = true;
      showCitation();
    }
  } catch {
    // Save can still parse the PDF on the server even if preview parsing fails.
  }
  if (runId === prepareRunId) {
    showPdfStatus('ready', pdfReadyLabel(asset), false);
  }
}

async function preparePaperCapture() {
  if (!capture || !connected) return;
  const runId = ++prepareRunId;
  pdfAsset = null;
  downloadCandidateUrl = null;
  pdfParsedOnServer = false;
  showPdfStatus('loading', capture.isDirectPdf ? 'Reading PDF…' : 'Finding PDF…', false);

  const candidates = [...(capture.pdfCandidates ?? [])];
  const draft = capture.draft;

  // Step 1: Resolve metadata via DOI / arXiv ID (also discovers open-access PDF URLs)
  if (draft.doi || draft.arxivId) {
    try {
      const resolved = await request('/api/v1/resolve-metadata', {
        doi: draft.doi,
        arxivId: draft.arxivId,
        url: draft.url,
      }, 6000);
      if (runId !== prepareRunId) return;
      capture.draft = enrichCapture(capture.draft, resolved, {
        overwriteFallbackTitle: !capture.hasStructuredTitle,
      });
      if (resolved?.title) capture.hasStructuredTitle = true;
      if (resolved?.pdfUrl && webUrl(resolved.pdfUrl) && !candidates.includes(resolved.pdfUrl)) {
        candidates.push(resolved.pdfUrl);
      }
      showCitation();
    } catch {
      // Continue to PDF discovery & parsing even if online lookup fails.
    }
  }

  if (runId !== prepareRunId) return;

  // Step 2: Try cache-first / same-origin PDF fetch
  if (candidates.length > 0) {
    showPdfStatus('loading', 'Loading PDF…', false);
    const asset = await fetchFirstValidPdf(candidates, runId);
    if (runId !== prepareRunId) return;
    if (asset) {
      pdfAsset = asset;
      if (capture.isDirectPdf || needsMetadataParsing(capture.draft)) {
        await parsePdfWithWren(asset, capture.draft.url, runId);
      } else {
        showPdfStatus('ready', pdfReadyLabel(asset), false);
      }
      return;
    }
  }

  if (runId !== prepareRunId) return;

  // Step 3: Check if this PDF was already downloaded in Chrome (e.g., via Google Scholar PDF Reader ↓)
  const recentDownload = await findRecentChromeDownload();
  if (runId !== prepareRunId) return;
  if (recentDownload) {
    pdfAsset = recentDownload;
    if (capture.isDirectPdf || needsMetadataParsing(capture.draft)) {
      await parsePdfWithWren(recentDownload, capture.draft.url, runId);
    } else {
      showPdfStatus('ready', pdfReadyLabel(recentDownload), false);
    }
    return;
  }

  // Step 4: If we have a PDF URL candidate, offer native Chrome download-and-attach on Save
  if (candidates.length > 0) {
    downloadCandidateUrl = candidates[0];
    showPdfStatus('download', 'PDF link · Download on save', true);
    return;
  }

  showPdfStatus('missing', 'No PDF found on page', true);
}

// Live-detect if the user clicks Download (↓) in Chrome / Google Scholar PDF Reader while the popup is open.
if (chrome.downloads?.onChanged) {
  chrome.downloads.onChanged.addListener(async (delta) => {
    if (delta.state?.current !== 'complete' || ownedDownloadIds.has(delta.id) || saving || saved || !connected || !capture) {
      return;
    }
    const recent = await findRecentChromeDownload();
    if (!recent || pdfAsset?.kind === 'bytes') return;
    const runId = ++prepareRunId;
    pdfAsset = recent;
    downloadCandidateUrl = null;
    pdfParsedOnServer = false;
    showFeedback('');
    if (needsMetadataParsing(capture.draft)) {
      await parsePdfWithWren(recent, capture.draft.url, runId);
    } else {
      showPdfStatus('ready', pdfReadyLabel(recent), false);
    }
  });
}

async function connect() {
  if (!settings.token) {
    connecting = false;
    showConnection('disconnected', 'Setup required');
    showSettings(true);
    showFeedback('Copy the token from Wren’s Connector settings.');
    updateControls();
    return;
  }

  connecting = true;
  connected = false;
  showConnection('connecting', 'Connecting…');
  showFeedback('');
  updateControls();

  try {
    showCollections(await request('/api/collections'));
    connected = true;
    showConnection('connected', 'Connected');
    showCitation();
    showSettings(false);
    if (!capture) {
      showFeedback('Open a paper or PDF tab to save it to Wren.');
    } else {
      preparePromise = preparePaperCapture();
    }
  } catch (error) {
    showConnection('disconnected', 'Disconnected');
    showSettings(true);
    const message = error.status === 401 || error.status === 403
      ? 'Copy the current token from Wren’s Connector settings.'
      : 'Open Wren, enable Connector Server, and check the port.';
    showFeedback(message, 'error');
  } finally {
    connecting = false;
    updateControls();
  }
}

ui['settings-toggle'].addEventListener('click', () => {
  showSettings(ui.settings.hidden);
});

ui.settings.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (connecting || saving) return;
  const port = Number(ui.port.value);
  const token = ui.token.value.trim();
  if (!validPort(port)) {
    showFeedback('Enter a port from 1 to 65535.', 'error');
    return;
  }
  if (!token || !/^[\x21-\x7E]+$/.test(token)) {
    showFeedback('Enter the token from Wren’s Connector settings.', 'error');
    return;
  }
  try {
    connecting = true;
    updateControls();
    await chrome.storage.local.set({ port, token });
    settings = { port, token };
    saved = false;
    ui['open-wren'].hidden = true;
  } catch {
    connecting = false;
    updateControls();
    showFeedback('Chrome could not store the connection settings.', 'error');
    return;
  }
  await connect();
});

ui.title.addEventListener('input', () => {
  titleEdited = true;
  updateControls();
});

ui['pdf-picker-btn'].addEventListener('click', () => {
  if (saving || saved) return;
  ui['pdf-file'].click();
});

ui['pdf-file'].addEventListener('change', async () => {
  const file = ui['pdf-file'].files?.[0];
  ui['pdf-file'].value = '';
  if (!file || saving || saved) return;
  if (file.size === 0 || file.size > MAX_PDF_BYTES) {
    showFeedback('Choose a PDF file under 100 MB.', 'error');
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isPdfBytes(bytes)) {
    showFeedback('Selected file is not a valid PDF.', 'error');
    return;
  }
  showFeedback('');
  const runId = ++prepareRunId;
  pdfAsset = { kind: 'bytes', bytes, filename: file.name, pdfUrl: undefined };
  downloadCandidateUrl = null;
  pdfParsedOnServer = false;
  await parsePdfWithWren(pdfAsset, capture?.draft?.url, runId);
});

ui.capture.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!capture || !connected || connecting || saving || saved) return;

  saving = true;
  showFeedback('');
  updateControls();

  let tempDownloadId = null;
  try {
    if (preparePromise) {
      await preparePromise;
    }

    const title = ui.title.value.trim();
    if (!title) {
      showFeedback('Enter a title.', 'error');
      return;
    }

    const collectionId = ui.collection.value ? Number(ui.collection.value) : undefined;
    let activeAsset = pdfAsset;

    // If direct fetch wasn't allowed (e.g., Cloudflare/PDF viewer), download via Chrome's download manager now.
    if (!activeAsset && downloadCandidateUrl) {
      showPdfStatus('loading', 'Downloading PDF via Chrome…', false);
      try {
        const downloaded = await downloadViaChrome(downloadCandidateUrl);
        tempDownloadId = downloaded.id;
        activeAsset = {
          kind: 'file',
          filePath: downloaded.filePath,
          fileSize: downloaded.fileSize,
          pdfUrl: downloaded.pdfUrl,
          filename: downloaded.filename,
        };
      } catch {
        showPdfStatus('download', 'Click viewer ↓ or Attach PDF', true);
        showFeedback(
          'Site blocked background download. Click the viewer’s Download (↓) button — Wren will auto-detect it — or click Attach PDF.',
          'error',
        );
        return;
      }
    }

    let result;
    if (activeAsset?.kind === 'bytes') {
      const headerPayload = {
        ...capture.draft,
        title,
        titleEdited,
        pdfUrl: activeAsset.pdfUrl,
        filename: activeAsset.filename,
        collectionId,
        skipRemoteLookup: pdfParsedOnServer,
      };
      result = await requestBinary(
        '/api/v1/captures/pdf',
        activeAsset.bytes,
        { 'X-Wren-Capture': encodeAsciiJsonHeader(headerPayload) },
        60000,
      );
    } else if (activeAsset?.kind === 'file') {
      const payload = {
        filePath: activeAsset.filePath,
        ...capture.draft,
        title,
        titleEdited,
        pdfUrl: activeAsset.pdfUrl,
        filename: activeAsset.filename,
        collectionId,
        skipRemoteLookup: pdfParsedOnServer,
      };
      result = await request('/api/v1/captures/pdf-file', payload, 60000);
    } else {
      result = await request('/api/v1/captures', { ...capture.draft, title, collectionId }, 10000);
    }

    if (tempDownloadId != null) {
      await cleanupOwnedDownload(tempDownloadId);
      tempDownloadId = null;
    }

    if (typeof result?.key !== 'string' || !result.key) throw new Error('Invalid capture response');
    if (typeof result.title === 'string' && result.title.trim() && !titleEdited) {
      ui.title.value = result.title.trim();
    }

    saved = true;
    pdfAsset = activeAsset;
    ui['pdf-picker-btn'].hidden = true;
    if (result.pdfAttached) {
      if (activeAsset) {
        if (Number.isInteger(result.pageCount) && result.pageCount > 0) {
          activeAsset.pageCount = result.pageCount;
        }
        showPdfStatus('ready', pdfReadyLabel(activeAsset), false);
      }
      const message = result.pdfAlreadySaved
        ? 'This PDF is already in Wren.'
        : result.alreadySaved
          ? 'PDF attached to existing reference in Wren.'
          : 'PDF saved with parsed metadata.';
      showFeedback(message, 'success');
      ui['open-wren'].href = result.attachmentKey
        ? `wren://open-pdf/library/items/${encodeURIComponent(result.key)}/${encodeURIComponent(result.attachmentKey)}`
        : `wren://select/library/items/${encodeURIComponent(result.key)}`;
      ui['open-wren'].textContent = result.attachmentKey ? 'Open PDF in Wren' : 'Open in Wren';
    } else {
      showFeedback(result.alreadySaved ? 'This reference is already in Wren.' : 'Reference link saved.', 'success');
      ui['open-wren'].href = `wren://select/library/items/${encodeURIComponent(result.key)}`;
      ui['open-wren'].textContent = 'Open in Wren';
    }
    ui['open-wren'].hidden = false;
  } catch (error) {
    if (tempDownloadId != null) {
      await cleanupOwnedDownload(tempDownloadId);
      tempDownloadId = null;
    }
    if (error.status === 401 || error.status === 403) {
      connected = false;
      showConnection('disconnected', 'Disconnected');
      showSettings(true);
      showFeedback('Copy the current token from Wren’s Connector settings.', 'error');
    } else {
      if (downloadCandidateUrl && !pdfAsset) {
        showPdfStatus('download', 'Click viewer ↓ or Attach PDF', true);
      }
      showFeedback(error.userMessage || 'Wren could not save the paper. Try again.', 'error');
    }
  } finally {
    saving = false;
    updateControls();
  }
});

try {
  updateControls();
  const [stored, activeCapture] = await Promise.all([
    chrome.storage.local.get(settings), captureActiveTab(),
  ]);
  settings = {
    port: validPort(stored.port) ? stored.port : defaultPort,
    token: typeof stored.token === 'string' ? stored.token : '',
  };
  ui.port.value = String(settings.port);
  ui.token.value = settings.token;
  capture = activeCapture;
  await connect();
} catch {
  connecting = false;
  showConnection('disconnected', 'Disconnected');
  showFeedback('Chrome could not start Wren Connector. Close the popup and try again.', 'error');
  updateControls();
}
