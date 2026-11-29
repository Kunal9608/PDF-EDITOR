(() => {
  // =====================================================================
  // 1. PRIVATE LOCAL STORAGE (Browser IndexedDB + localStorage — Zero DB)
  // =====================================================================
  const DB_NAME = 'orbit_pdf_private_vault_v2';
  const STORE_NAME = 'documents';
  const SIG_STORAGE_KEY = 'orbit_saved_signatures_v1';

  const Vault = {
    _db: null,
    async open() {
      if (this._db) return this._db;
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => { this._db = req.result; resolve(this._db); };
        req.onerror = () => reject(req.error);
      });
    },
    async listDocs() {
      const db = await this.open();
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = (req.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          resolve(items);
        };
        req.onerror = () => resolve([]);
      });
    },
    async getDoc(id) {
      const db = await this.open();
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    },
    async saveDoc(docObj) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(docObj);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async deleteDoc(id) {
      const db = await this.open();
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
      });
    },
    async clearAll() {
      const db = await this.open();
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
      });
    },
  };

  function b64ToBlob(b64, mime = 'application/pdf') {
    const clean = b64.includes(',') ? b64.split(',')[1] : b64;
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function fileToB64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  function getSavedSignatures() {
    try { return JSON.parse(localStorage.getItem(SIG_STORAGE_KEY) || '[]'); } catch { return []; }
  }
  function saveSignatureLocally(dataUrl) {
    const list = getSavedSignatures().filter((s) => s !== dataUrl);
    list.unshift(dataUrl);
    localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(list.slice(0, 8)));
  }

  // =====================================================================
  // 2. APPLICATION STATE & LOCKS
  // =====================================================================
  const state = {
    docId: null,
    filename: 'document.pdf',
    originalPdfB64: null,
    currentPdfB64: null,
    ocrCache: {}, // { [pageNum]: TextBlock[] }
    undoStack: [],
    redoStack: [],
    analysis: null,
    recentDocs: [],
    currentPage: 1,
    zoom: 100,
    activeTool: 'select',
    shapeType: 'rect',
    viewMode: 'editable',
    selectedSpan: null,
    selectedObject: null,
    selectedLocalObj: null,
    editingSpanId: null,
    // Client-side instant edit layers (baked cleanly in 1 batch on Save/Export)
    localMasks: {},    // { [pageNum]: [{ id, bbox, color }] }
    localObjects: {},  // { [pageNum]: [{ id, kind, label, bbox, rotation, opacity, ... }] }
    pendingDeletes: [], // [{ type, payload }]
    // Locks to prevent double submission
    busyLock: false,
    transformLockUntil: 0,
    // Vault Filter
    vaultQuery: '',
    vaultFilter: 'all',
    // Draw Ink
    isDrawingInk: false,
    currentStroke: [],
    inkColor: '#1558C9',
    // Signature Studio
    sigMode: 'draw',
    sigDrawing: false,
    sigHasInk: false,
    sigColor: '#0F172A',
    // Draggable placement object
    pendingPlace: null, // { imageBase64, x, y, width, height }
    // AI / Export / Find
    aiTab: 'qa',
    aiScope: 'page',
    exportFormat: 'pdf',
    findMatches: [],
    findIdx: 0,
  };

  const $ = (id) => document.getElementById(id);
  const refreshIcons = () => { if (window.lucide) window.lucide.createIcons(); };

  // =====================================================================
  // 3. CUSTOM TOAST & DIALOG SYSTEM (Zero native alert/confirm/prompt)
  // =====================================================================
  let toastSeq = 0;
  function _renderToastInner(el, message, type) {
    const iconName =
      type === 'loading' ? 'loader-2' : type === 'success' ? 'check-circle-2' : type === 'error' ? 'alert-circle' : 'sparkles';
    const closeHtml =
      type === 'loading'
        ? ''
        : `<button class="toast-close" type="button" title="Dismiss"><i data-lucide="x"></i></button>`;
    el.innerHTML = `<i data-lucide="${iconName}" class="${type === 'loading' ? 'spin' : ''}"></i><span class="toast-msg">${message}</span>${closeHtml}`;
    const closeBtn = el.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.onclick = () => {
        if (el._timer) clearTimeout(el._timer);
        el.remove();
      };
    }
  }

  function showToast(message, type = 'info', duration = 3200) {
    const id = `toast-${++toastSeq}`;
    const el = document.createElement('div');
    el.id = id;
    el.className = `toast ${type}`;
    _renderToastInner(el, message, type);
    $('toast-container').appendChild(el);
    refreshIcons();
    if (type !== 'loading' && duration > 0) {
      el._timer = setTimeout(() => el.remove(), duration);
    }
    return id;
  }

  function updateToast(id, message, type = 'success', duration = 2600) {
    const el = $(id);
    if (!el) return showToast(message, type, duration);
    if (el._timer) clearTimeout(el._timer);
    el.className = `toast ${type}`;
    _renderToastInner(el, message, type);
    refreshIcons();
    if (type !== 'loading' && duration > 0) {
      el._timer = setTimeout(() => el.remove(), duration);
    }
  }

  function showConfirm({ title = 'Confirm Action', subtitle = '', message = '', confirmText = 'Confirm', danger = false }) {
    return new Promise((resolve) => {
      $('confirm-title').textContent = title;
      $('confirm-subtitle').textContent = subtitle;
      $('confirm-message').textContent = message;
      const okBtn = $('confirm-ok');
      okBtn.textContent = confirmText;
      okBtn.className = danger ? 'btn-danger' : 'btn-lime';
      $('confirm-icon-box').className = danger ? 'feat-icon red' : 'feat-icon cobalt';
      $('modal-confirm').classList.remove('hidden');

      const cleanup = (val) => {
        $('modal-confirm').classList.add('hidden');
        resolve(val);
      };
      okBtn.onclick = () => cleanup(true);
      $('confirm-cancel').onclick = () => cleanup(false);
      $('confirm-close-x').onclick = () => cleanup(false);
    });
  }

  function showPrompt({ title = 'Enter Text', subtitle = '', placeholder = '', defaultValue = '', confirmText = 'Apply' }) {
    return new Promise((resolve) => {
      $('prompt-title').textContent = title;
      $('prompt-subtitle').textContent = subtitle;
      const inp = $('prompt-input');
      inp.placeholder = placeholder;
      inp.value = defaultValue;
      $('prompt-ok').textContent = confirmText;
      $('modal-prompt').classList.remove('hidden');
      setTimeout(() => { inp.focus(); inp.select(); }, 40);

      const cleanup = (val) => {
        $('modal-prompt').classList.add('hidden');
        inp.onkeydown = null;
        resolve(val);
      };
      $('prompt-ok').onclick = () => cleanup(inp.value);
      $('prompt-cancel').onclick = () => cleanup(null);
      $('prompt-close-x').onclick = () => cleanup(null);
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') cleanup(inp.value);
        if (e.key === 'Escape') cleanup(null);
      };
    });
  }

  // Prevents double clicking & shows spinner + toast while async task runs
  async function runLockedTask(btn, busyLabel, toastMsg, fn) {
    if (state.busyLock) {
      showToast('Please wait, current task is finishing...', 'info', 1800);
      return null;
    }
    state.busyLock = true;
    const prevHtml = btn ? btn.innerHTML : null;
    const prevDisabled = btn ? btn.disabled : false;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="spin"></i><span>${busyLabel}</span>`;
      refreshIcons();
    }
    setSaveStatus(busyLabel, 'saving');
    const tid = toastMsg ? showToast(toastMsg, 'loading', 0) : null;

    try {
      const res = await fn(tid);
      setSaveStatus('LOCAL SYNC', 'saved');
      return res;
    } catch (err) {
      console.error(err);
      if (tid) updateToast(tid, err?.message || 'Operation failed', 'error', 3500);
      else showToast(err?.message || 'Operation failed', 'error', 3500);
      setSaveStatus('Action failed', 'error');
      return null;
    } finally {
      state.busyLock = false;
      if (btn) {
        btn.disabled = prevDisabled;
        btn.innerHTML = prevHtml;
        refreshIcons();
      }
    }
  }

  function setSaveStatus(text, mode = 'saved') {
    const badge = $('save-badge');
    const txt = $('save-badge-text');
    if (!badge || !txt) return;
    badge.className = `save-badge ${mode}`;
    txt.textContent = text;
  }

  function countPendingEdits() {
    let count = state.pendingDeletes.length;
    (state.analysis?.pages || []).forEach((p) => {
      (p.text_blocks || []).forEach((b) =>
        (b.lines || []).forEach((l) =>
          (l.spans || []).forEach((s) => {
            if (s._dirty) count++;
          })
        )
      );
    });
    Object.values(state.localObjects || {}).forEach((arr) => {
      count += (arr || []).length;
    });
    return count;
  }

  function updateSyncBadge() {
    const n = countPendingEdits();
    if (n > 0) {
      setSaveStatus(`${n} ${n === 1 ? 'EDIT' : 'EDITS'} • SAVE PDF`, 'pending');
    } else {
      setSaveStatus('LOCAL SYNC', 'saved');
    }
  }

  // Fast offscreen paper color sampler (< 1ms) for seamless local text masking
  let _paperCanvas = null;
  let _paperCtx = null;
  let _paperImgSrc = '';

  function ensurePaperSampler() {
    const img = $('pdf-page-img');
    if (!img || !img.complete || !img.naturalWidth) return false;
    if (_paperImgSrc === img.src && _paperCanvas) return true;
    _paperCanvas = document.createElement('canvas');
    _paperCanvas.width = img.naturalWidth;
    _paperCanvas.height = img.naturalHeight;
    _paperCtx = _paperCanvas.getContext('2d', { willReadFrequently: true });
    _paperCtx.drawImage(img, 0, 0);
    _paperImgSrc = img.src;
    return true;
  }

  function samplePaperColor(bbox) {
    try {
      if (!ensurePaperSampler()) return '#FFFFFF';
      const page = getActivePage();
      const pw = page?.width || 595;
      const ph = page?.height || 842;
      const sx = _paperCanvas.width / pw;
      const sy = _paperCanvas.height / ph;
      const x0 = Math.max(0, Math.floor((bbox.x - 2) * sx));
      const y0 = Math.max(0, Math.floor((bbox.y - 2) * sy));
      const x1 = Math.min(_paperCanvas.width - 1, Math.ceil((bbox.x + bbox.width + 2) * sx));
      const y1 = Math.min(_paperCanvas.height - 1, Math.ceil((bbox.y + bbox.height + 2) * sy));
      const pts = [
        [x0, y0], [Math.floor((x0 + x1) / 2), y0], [x1, y0],
        [x0, y1], [Math.floor((x0 + x1) / 2), y1], [x1, y1],
      ];
      let rs = [], gs = [], bs = [];
      for (const [px, py] of pts) {
        const d = _paperCtx.getImageData(px, py, 1, 1).data;
        if (d[0] + d[1] + d[2] > 380) {
          rs.push(d[0]); gs.push(d[1]); bs.push(d[2]);
        }
      }
      if (!rs.length) return '#FFFFFF';
      rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
      const mid = Math.floor(rs.length / 2);
      return `rgb(${rs[mid]}, ${gs[mid]}, ${bs[mid]})`;
    } catch {
      return '#FFFFFF';
    }
  }

  // Samples true core ink color & single-line glyph height from the rendered PDF page image (<1ms)
  function sampleInkStyleFromCanvas(bbox) {
    try {
      if (!ensurePaperSampler() || !bbox) return null;
      const page = getActivePage();
      const pw = page?.width || 595;
      const ph = page?.height || 842;
      const sx = _paperCanvas.width / pw;
      const sy = _paperCanvas.height / ph;
      const x0 = Math.max(0, Math.floor(bbox.x * sx));
      const y0 = Math.max(0, Math.floor(bbox.y * sy));
      const x1 = Math.min(_paperCanvas.width, Math.ceil((bbox.x + bbox.width) * sx));
      const y1 = Math.min(_paperCanvas.height, Math.ceil((bbox.y + bbox.height) * sy));
      const w = x1 - x0;
      const h = y1 - y0;
      if (w < 2 || h < 2) return null;

      const data = _paperCtx.getImageData(x0, y0, w, h).data;
      const lums = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        lums[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
      }
      const sorted = Float32Array.from(lums).sort();
      const bgLum = sorted[Math.floor(sorted.length * 0.78)];
      const thresh = Math.min(180, bgLum - 26);

      const inkPixels = [];
      let activeRows = 0;
      let minInkRow = h, maxInkRow = -1;
      for (let r = 0; r < h; r++) {
        let rowCount = 0;
        for (let c = 0; c < w; c++) {
          const idx = r * w + c;
          if (lums[idx] <= thresh) {
            rowCount++;
            inkPixels.push({ lum: lums[idx], r: data[idx * 4], g: data[idx * 4 + 1], b: data[idx * 4 + 2] });
          }
        }
        if (rowCount >= 2) {
          activeRows++;
          if (r < minInkRow) minInkRow = r;
          if (r > maxInkRow) maxInkRow = r;
        }
      }
      if (inkPixels.length < 4) return null;
      inkPixels.sort((a, b) => a.lum - b.lum);
      const coreCount = Math.max(2, Math.floor(inkPixels.length * 0.25));
      const core = inkPixels.slice(0, coreCount);
      const mr = core[Math.floor(coreCount / 2)].r;
      const mg = core[Math.floor(coreCount / 2)].g;
      const mb = core[Math.floor(coreCount / 2)].b;
      const hex = `#${mr.toString(16).padStart(2, '0')}${mg.toString(16).padStart(2, '0')}${mb.toString(16).padStart(2, '0')}`;
      const glyphH_pt = activeRows > 0 ? Math.max(4.5, (maxInkRow - minInkRow + 1) / sy) : null;
      return { color: hex, glyphH_pt };
    } catch {
      return null;
    }
  }

  function calibrateOcrSpan(span) {
    if (!span || span._calibrated || span._isNew || span._styleOverridden) return;
    const isOcrSpan = /^(nvidia_|ocr_|tess_)/.test(span.id || '') || Boolean(getActivePage()?.has_blur);
    if (!isOcrSpan) return;
    const sampled = sampleInkStyleFromCanvas(span._origBbox || span.bbox);
    if (sampled) {
      if (sampled.color) span.color = sampled.color;
      if (sampled.glyphH_pt && !(span.text || '').includes('\n')) {
        const estPt = Math.round(Math.max(5.5, Math.min(28, sampled.glyphH_pt / 0.74)) * 10) / 10;
        if (!span.font_size || span.font_size > estPt * 1.18 || span.font_size < estPt * 0.7) {
          span.font_size = estPt;
        }
      }
    }
    span._calibrated = true;
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 KB';
    if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function getCssFontFamily(fontName) {
    const fn = (fontName || '').toLowerCase();
    if (fn.includes('space grotesk')) return "'Space Grotesk', sans-serif";
    if (fn.includes('poppins')) return "'Poppins', sans-serif";
    if (fn.includes('playfair')) return "'Playfair Display', Georgia, serif";
    if (fn.includes('merriweather')) return "'Merriweather', Georgia, serif";
    if (fn.includes('jetbrains')) return "'JetBrains Mono', monospace";
    if (fn.includes('dancing')) return "'Dancing Script', 'Segoe Script', cursive";
    if (fn.includes('segoe script')) return "'Segoe Script', 'Dancing Script', cursive";
    if (fn.includes('ink free')) return "'Ink Free', 'Segoe Script', cursive";
    if (fn.includes('comic')) return "'Comic Sans MS', cursive";
    if (fn.includes('impact')) return "Impact, 'Arial Black', sans-serif";
    if (fn.includes('stencil')) return "Stencil, Impact, fantasy";
    if (fn.includes('copperplate')) return "'Copperplate Gothic Bold', Copperplate, serif";
    if (fn.includes('rockwell')) return "Rockwell, Georgia, serif";
    if (fn.includes('garamond')) return "Garamond, Georgia, serif";
    if (fn.includes('palatino')) return "'Palatino Linotype', Palatino, Georgia, serif";
    if (fn.includes('bahnschrift')) return "Bahnschrift, 'Arial Narrow', sans-serif";
    if (fn.includes('consolas')) return "Consolas, monospace";
    if (fn.includes('trebuchet')) return "'Trebuchet MS', sans-serif";
    if (fn.includes('georgia')) return "Georgia, serif";
    if (fn.includes('verdana')) return "Verdana, sans-serif";
    if (fn.includes('calibri')) return "Calibri, 'Inter', sans-serif";
    if (fn.includes('times') || fn.includes('serif')) return "'Times New Roman', Georgia, serif";
    if (fn.includes('cour') || fn.includes('mono')) return "'Courier New', monospace";
    return "Arial, Helvetica, sans-serif";
  }

  function getActivePage() {
    return state.analysis?.pages?.find((p) => p.page_number === state.currentPage) || null;
  }

  // =====================================================================
  // 4. LOCAL VAULT PERSISTENCE & UNDO/REDO
  // =====================================================================
  async function persistCurrentDoc() {
    if (!state.docId || !state.currentPdfB64 || !state.analysis) return;
    const thumb = state.analysis.pages?.[0]?.preview_url || '';
    const record = {
      id: state.docId,
      filename: state.filename,
      fileSize: Math.round((state.currentPdfB64.length * 3) / 4),
      pageCount: state.analysis.page_count,
      isScanned: state.analysis.is_scanned,
      thumbnailDataUrl: thumb,
      originalPdfB64: state.originalPdfB64,
      currentPdfB64: state.currentPdfB64,
      ocrCache: state.ocrCache,
      localMasks: state.localMasks,
      localObjects: state.localObjects,
      pendingDeletes: state.pendingDeletes,
      analysis: state.analysis,
      updatedAt: Date.now(),
    };
    await Vault.saveDoc(record);
  }

  // Debounced 30-second local vault auto-backup (prevents heavy writes on every micro-edit)
  let _backupTimer = null;
  function scheduleAutoBackup() {
    if (_backupTimer) return;
    _backupTimer = setTimeout(() => {
      _backupTimer = null;
      persistCurrentDoc();
    }, 30000);
  }
  window.addEventListener('beforeunload', () => {
    if (_backupTimer) {
      clearTimeout(_backupTimer);
      _backupTimer = null;
      persistCurrentDoc();
    }
  });

  function pushUndoSnapshot() {
    if (!state.currentPdfB64) return;
    state.undoStack.push({
      pdfB64: state.currentPdfB64,
      ocrCache: JSON.parse(JSON.stringify(state.ocrCache)),
      analysis: state.analysis ? JSON.parse(JSON.stringify(state.analysis)) : null,
      localMasks: JSON.parse(JSON.stringify(state.localMasks)),
      localObjects: JSON.parse(JSON.stringify(state.localObjects)),
      pendingDeletes: JSON.parse(JSON.stringify(state.pendingDeletes)),
      currentPage: state.currentPage,
    });
    if (state.undoStack.length > 25) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    $('btn-undo').disabled = state.undoStack.length === 0;
    $('btn-redo').disabled = state.redoStack.length === 0;
  }

  function applyCachedOcrToAnalysis(analysis) {
    if (!analysis?.pages) return;
    analysis.pages.forEach((p) => {
      const cached = state.ocrCache[String(p.page_number)];
      if (cached && cached.length > 0 && p.text_blocks.length === 0) {
        p.text_blocks = cached;
        p.is_scanned = false;
      }
    });
  }

  // =====================================================================
  // 5. DASHBOARD & DOCUMENT OPEN / UPLOAD
  // =====================================================================
  async function loadVaultDashboard() {
    state.recentDocs = await Vault.listDocs();
    renderDashboard();
  }

  function renderDashboard() {
    const totalFiles = state.recentDocs.length;
    const totalPages = state.recentDocs.reduce((acc, d) => acc + (d.pageCount || 1), 0);
    $('recent-count').textContent = `${totalFiles} ${totalFiles === 1 ? 'FILE' : 'FILES'}`;
    if ($('vault-stats-pages')) {
      $('vault-stats-pages').textContent = `${totalPages} ${totalPages === 1 ? 'PAGE' : 'PAGES'}`;
    }
    $('btn-clear-vault').classList.toggle('hidden', totalFiles === 0);

    const q = (state.vaultQuery || '').trim().toLowerCase();
    const filtered = state.recentDocs.filter((d) => {
      const cat = d.category || 'pdf';
      const matchQuery = !q || (d.filename || '').toLowerCase().includes(q);
      const matchFilter =
        state.vaultFilter === 'all' ||
        (state.vaultFilter === 'pdf' && cat === 'pdf') ||
        (state.vaultFilter === 'word' && cat === 'word') ||
        (state.vaultFilter === 'sheet' && cat === 'sheet') ||
        (state.vaultFilter === 'slides' && cat === 'slides') ||
        (state.vaultFilter === 'scanned' && d.isScanned) ||
        (state.vaultFilter === 'native' && !d.isScanned);
      return matchQuery && matchFilter;
    });

    const grid = $('recent-grid');
    if (!totalFiles) {
      grid.innerHTML = `<div class="info-card" style="grid-column:1/-1;text-align:center;padding:34px">Your private local vault is empty. Drop any <strong>PDF, Word, Excel, CSV, PowerPoint</strong> or click <strong>+ Word Doc / + Excel Sheet / + PowerPoint</strong> above.</div>`;
      return;
    }
    if (!filtered.length) {
      grid.innerHTML = `<div class="info-card" style="grid-column:1/-1;text-align:center;padding:28px">No documents match your current search or filter.</div>`;
      return;
    }
    const catMeta = {
      pdf: { label: 'PDF', icon: 'file-text', cls: 'cobalt' },
      word: { label: 'WORD', icon: 'file-type-2', cls: 'cobalt' },
      sheet: { label: 'SHEET', icon: 'table-2', cls: 'lime' },
      slides: { label: 'SLIDES', icon: 'presentation', cls: 'amber' },
      code: { label: 'CODE', icon: 'code-2', cls: 'neutral' },
    };
    grid.innerHTML = filtered
      .map((d) => {
        const cat = d.category || 'pdf';
        const cm = catMeta[cat] || catMeta.pdf;
        const thumbHtml = d.thumbnailDataUrl
          ? `<img src="${d.thumbnailDataUrl}" alt="${d.filename}" loading="lazy" />`
          : `<div class="office-thumb-placeholder ${cat}"><i data-lucide="${cm.icon}"></i><span>${cm.label}</span></div>`;
        const countLabel =
          cat === 'sheet'
            ? `${d.sheetCount || 1} ${(d.sheetCount || 1) === 1 ? 'SHEET' : 'SHEETS'}`
            : cat === 'slides'
              ? `${d.slideCount || 1} ${(d.slideCount || 1) === 1 ? 'SLIDE' : 'SLIDES'}`
              : cat === 'word'
                ? `${d.wordCount || 0} WORDS`
                : `${d.pageCount || 1} ${(d.pageCount || 1) === 1 ? 'PAGE' : 'PAGES'}`;
        return `
      <div class="doc-card" data-open-doc="${d.id}">
        <div class="doc-thumb">
          ${thumbHtml}
          <span class="cat-tag ${cm.cls}">${cm.label}</span>
          ${d.isScanned ? '<span class="scan-tag">SCANNED</span>' : ''}
          <span class="doc-open-chip">OPEN &rarr;</span>
        </div>
        <div class="doc-meta-row">
          <span class="doc-card-title">${d.filename}</span>
          <button class="icon-btn-xs danger" data-del-doc="${d.id}" title="Delete from Vault"><i data-lucide="trash-2"></i></button>
        </div>
        <div class="doc-sub-meta tabular-nums">
          <span>${countLabel}</span>
          <span>${formatBytes(d.fileSize || 0)}</span>
        </div>
      </div>`;
      })
      .join('');
    refreshIcons();
  }

  function showDashboardView() {
    state.docId = null;
    state.analysis = null;
    state.selectedSpan = null;
    state.pendingPlace = null;
    if (window.OrbitOfficeRouter) window.OrbitOfficeRouter.deactivateAll();
    $('dashboard-view').classList.remove('hidden');
    $('editor-view').classList.add('hidden');
    $('tool-ribbon').classList.add('hidden');
    $('topbar-actions').classList.add('hidden');
    $('doc-title-wrap').classList.add('hidden');
    $('statusbar').classList.add('hidden');
    $('dashboard-actions').classList.remove('hidden');
    $('btn-toggle-left').classList.add('hidden');
    if ($('brand-mode-tag')) $('brand-mode-tag').textContent = 'OS // STUDIO';
    if ($('view-mode-group')) $('view-mode-group').classList.remove('hidden');
    if ($('btn-toggle-right')) $('btn-toggle-right').classList.remove('hidden');
    closeDrawers();
    loadVaultDashboard();
  }

  function showEditorView() {
    if (window.OrbitOfficeRouter) window.OrbitOfficeRouter.deactivateAll();
    $('dashboard-view').classList.add('hidden');
    $('editor-view').classList.remove('hidden');
    $('tool-ribbon').classList.remove('hidden');
    $('topbar-actions').classList.remove('hidden');
    $('doc-title-wrap').classList.remove('hidden');
    $('statusbar').classList.remove('hidden');
    $('dashboard-actions').classList.add('hidden');
    $('btn-toggle-left').classList.remove('hidden');
    if ($('brand-mode-tag')) $('brand-mode-tag').textContent = 'OS // PDF';
    if ($('view-mode-group')) $('view-mode-group').classList.remove('hidden');
    if ($('btn-toggle-right')) $('btn-toggle-right').classList.remove('hidden');
  }

  const ANALYSIS_LABELS = [
    'Reading PDF privately in browser',
    'Inspecting page dimensions & fonts',
    'Extracting text & vector layers',
    'Analyzing scan / photo regions',
    'Saving encrypted to local IndexedDB',
    'Studio ready!',
  ];

  function openAnalysisModal() {
    $('modal-analysis').classList.remove('hidden');
    let step = 0;
    const renderSteps = () => {
      $('analysis-steps').innerHTML = ANALYSIS_LABELS.map((lbl, i) => {
        const cls = i < step ? 'done' : i === step ? 'active' : '';
        const icon = i < step ? 'check-circle-2' : i === step ? 'loader-2' : 'circle';
        return `<div class="analysis-step ${cls}"><i data-lucide="${icon}" class="${i === step ? 'spin' : ''}"></i><span>${lbl}</span></div>`;
      }).join('');
      refreshIcons();
    };
    renderSteps();
    const timer = setInterval(() => { if (step < ANALYSIS_LABELS.length - 1) { step++; renderSteps(); } }, 240);
    return () => { clearInterval(timer); $('modal-analysis').classList.add('hidden'); };
  }

  async function openNewPdfBytes(filename, pdfB64, precomputedAnalysis = null) {
    const closeModal = openAnalysisModal();
    try {
      let analysis = precomputedAnalysis;
      if (!analysis) {
        const fd = new FormData();
        fd.append('file', b64ToBlob(pdfB64), filename);
        const res = await fetch('/api/stateless/analyze', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Analysis failed');
        analysis = await res.json();
      }
      state.docId = crypto.randomUUID ? crypto.randomUUID() : `doc_${Date.now()}`;
      state.filename = filename;
      state.originalPdfB64 = pdfB64;
      state.currentPdfB64 = pdfB64;
      state.ocrCache = {};
      state.localMasks = {};
      state.localObjects = {};
      state.pendingDeletes = [];
      state.undoStack = [];
      state.redoStack = [];
      state.currentPage = 1;
      state.selectedSpan = null;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.pendingPlace = null;
      state.analysis = analysis;
      // Auto-fit PDF/Image cleanly on phones & small tablets
      if (window.innerWidth <= 768 && analysis?.pages?.[0]?.width) {
        const availW = Math.max(240, window.innerWidth - 28);
        state.zoom = Math.min(120, Math.max(35, Math.round((availW / analysis.pages[0].width) * 100)));
      } else {
        state.zoom = 100;
      }
      await persistCurrentDoc();
      closeModal();
      updateHistoryButtons();
      updateSyncBadge();
      showEditorView();
      renderEditor();
    } catch (e) {
      closeModal();
      showToast('Failed to analyze PDF file', 'error');
    }
  }

  async function openVaultDocument(id) {
    const rec = await Vault.getDoc(id);
    if (!rec) return showToast('Document not found in local vault', 'error');
    if (rec.category && rec.category !== 'pdf' && window.OrbitOfficeRouter) {
      return window.OrbitOfficeRouter.openFromVault(rec);
    }
    const closeModal = openAnalysisModal();
    try {
      let analysis = rec.analysis || null;
      if (!analysis) {
        const fd = new FormData();
        fd.append('file', b64ToBlob(rec.currentPdfB64), rec.filename);
        const res = await fetch('/api/stateless/analyze', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Analyze failed');
        analysis = await res.json();
      }

      state.docId = rec.id;
      state.filename = rec.filename;
      state.originalPdfB64 = rec.originalPdfB64;
      state.currentPdfB64 = rec.currentPdfB64;
      state.ocrCache = rec.ocrCache || {};
      state.localMasks = rec.localMasks || {};
      state.localObjects = rec.localObjects || {};
      state.pendingDeletes = rec.pendingDeletes || [];
      state.undoStack = [];
      state.redoStack = [];
      state.currentPage = 1;
      state.selectedSpan = null;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.pendingPlace = null;
      applyCachedOcrToAnalysis(analysis);
      state.analysis = analysis;
      if (window.innerWidth <= 768 && analysis?.pages?.[0]?.width) {
        const availW = Math.max(240, window.innerWidth - 28);
        state.zoom = Math.min(120, Math.max(35, Math.round((availW / analysis.pages[0].width) * 100)));
      } else {
        state.zoom = 100;
      }
      closeModal();
      updateHistoryButtons();
      updateSyncBadge();
      showEditorView();
      renderEditor();
    } catch (e) {
      closeModal();
      showToast('Failed to open local document', 'error');
    }
  }

  // =====================================================================
  // 6. RENDERING EDITOR (Sidebar, Canvas, Draggable Box, Inspector)
  // =====================================================================
  function renderEditor() {
    if (!state.analysis) return;
    $('doc-title').textContent = state.filename;
    renderSidebar();
    renderCanvas();
    renderInspector();
    renderStatusBar();
    refreshIcons();
  }

  function renderSidebar() {
    const pages = state.analysis.pages;
    $('sidebar-page-count').textContent = `${pages.length} ${pages.length === 1 ? 'Page' : 'Pages'}`;
    $('pages-list').innerHTML = pages
      .map(
        (p, idx) => `
      <div class="page-thumb-card ${p.page_number === state.currentPage ? 'active' : ''}" data-select-page="${p.page_number}">
        <div class="page-thumb-box">
          <img src="${p.preview_url}" alt="Page ${p.page_number}" loading="lazy" />
          ${p.is_scanned ? '<span class="scan-tag">SCAN</span>' : ''}
          <div class="page-thumb-actions">
            <button class="mini-act-btn" data-rot-page="${p.page_number}" title="Rotate 90°"><i data-lucide="rotate-cw"></i></button>
            <button class="mini-act-btn" data-dup-page="${p.page_number}" title="Duplicate"><i data-lucide="copy"></i></button>
            ${idx > 0 ? `<button class="mini-act-btn" data-move-up="${idx}" title="Move Up"><i data-lucide="arrow-up"></i></button>` : ''}
            ${idx < pages.length - 1 ? `<button class="mini-act-btn" data-move-down="${idx}" title="Move Down"><i data-lucide="arrow-down"></i></button>` : ''}
            ${pages.length > 1 ? `<button class="mini-act-btn danger" data-del-page="${p.page_number}" title="Delete"><i data-lucide="trash-2"></i></button>` : ''}
          </div>
        </div>
        <div class="page-thumb-foot tabular-nums">
          <span>Page ${p.page_number}</span>
          <span class="muted-text">${p.text_blocks.length} blocks</span>
        </div>
      </div>`
      )
      .join('');

    const active = getActivePage();
    if (active) {
      const items = [];
      const localObjs = state.localObjects[String(state.currentPage)] || [];
      localObjs.forEach((obj) => {
        const isObjSel = state.selectedLocalObj?.id === obj.id;
        const lbl = (obj.label || obj.kind || 'Layer').replace(/</g, '&lt;');
        const ic = obj.kind === 'watermark' ? 'stamp' : obj.kind === 'shape' ? 'square' : obj.kind === 'ink' ? 'pen-tool' : 'image';
        items.push(`
          <div class="layer-row">
            <button class="layer-item ${isObjSel ? 'active' : ''}" data-layer-local="${obj.id}"><i data-lucide="${ic}"></i><span>${lbl}</span></button>
            <button class="layer-del-btn" data-del-local="${obj.id}" title="Remove"><i data-lucide="trash-2"></i></button>
          </div>`);
      });
      getSelectableObjects(active).forEach((obj) => {
        const isObjSel = state.selectedObject?.id === obj.id;
        const lbl = (obj.label || 'Embedded Object').replace(/</g, '&lt;');
        items.push(`
          <div class="layer-row">
            <button class="layer-item ${isObjSel ? 'active' : ''}" data-layer-obj="${obj.id}"><i data-lucide="image"></i><span>${lbl}</span></button>
            <button class="layer-del-btn" data-del-obj="${obj.id}" title="Remove from PDF"><i data-lucide="trash-2"></i></button>
          </div>`);
      });
      active.text_blocks.forEach((b, i) => {
        const firstSpan = b.lines?.[0]?.spans?.[0];
        if (!firstSpan) return;
        const isSel = state.selectedSpan?.id === firstSpan.id;
        items.push(`<button class="layer-item ${isSel ? 'active' : ''}" data-layer-span="${firstSpan.id}"><i data-lucide="type"></i><span>${(b.text || `Text ${i + 1}`).replace(/</g, '&lt;')}</span></button>`);
      });
      $('layers-list').innerHTML = items.length ? items.join('') : '<div class="muted-text" style="padding:12px">No text layers or objects yet.</div>';
    }
  }

  function renderCanvas() {
    const page = getActivePage();
    if (!page) return;
    const scale = state.zoom / 100;
    const w = page.width * scale;
    const h = page.height * scale;

    const sheet = $('pdf-sheet');
    sheet.style.width = `${w}px`;
    sheet.style.height = `${h}px`;
    sheet.style.cursor =
      state.activeTool === 'edit_text' || state.activeTool === 'add_text'
        ? 'text'
        : ['draw', 'shape', 'redact', 'note'].includes(state.activeTool)
        ? 'crosshair'
        : 'default';

    $('pdf-page-img').src = page.preview_url;

    // Context banners
    $('banner-draw').classList.toggle('hidden', state.activeTool !== 'draw');
    $('banner-ocr').classList.toggle('hidden', !(page.is_scanned && page.text_blocks.length === 0));
    $('banner-blur').classList.toggle('hidden', !page.has_blur);
    $('banner-place').classList.toggle('hidden', !state.pendingPlace);

    // Draggable object overlay
    const dragBox = $('draggable-box');
    if (state.pendingPlace) {
      const p = state.pendingPlace;
      dragBox.style.left = `${p.x * scale}px`;
      dragBox.style.top = `${p.y * scale}px`;
      dragBox.style.width = `${p.width * scale}px`;
      dragBox.style.height = `${p.height * scale}px`;
      $('draggable-img').src = p.imageBase64;
      dragBox.classList.remove('hidden');
    } else {
      dragBox.classList.add('hidden');
    }

    const svg = $('ink-svg');
    svg.setAttribute('viewBox', `0 0 ${page.width} ${page.height}`);
    svg.innerHTML = '';

    const overlay = $('text-overlay');
    const objOverlay = $('object-overlay');
    const patchLayer = $('live-patch-layer');
    const localLayer = $('live-objects-layer');
    if (state.viewMode === 'original') {
      overlay.innerHTML = '';
      if (objOverlay) objOverlay.innerHTML = '';
      if (patchLayer) patchLayer.innerHTML = '';
      if (localLayer) localLayer.innerHTML = '';
      $('floating-toolbar').classList.add('hidden');
      $('obj-floating-bar')?.classList.add('hidden');
      updateTextTransformBox(scale);
      updateObjectTransformBox(scale);
      return;
    }

    // Render instant frontend masks & modified/added text patches (0ms)
    if (patchLayer) {
      const pKey = String(state.currentPage);
      const masks = state.localMasks[pKey] || [];
      let patchHtml = masks
        .map((m) => {
          const left = (m.bbox.x - 1) * scale;
          const top = (m.bbox.y - 1) * scale;
          const mw = (m.bbox.width + 2) * scale;
          const mh = (m.bbox.height + 2) * scale;
          return `<div class="live-mask-patch" style="left:${left}px;top:${top}px;width:${mw}px;height:${mh}px;background:${m.color || '#FFFFFF'}"></div>`;
        })
        .join('');

      page.text_blocks.forEach((b) => {
        b.lines.forEach((l) => {
          l.spans.forEach((s) => {
            if (!s._dirty) return;
            const left = s.bbox.x * scale;
            const top = s.bbox.y * scale;
            const sw = Math.max(12, s.bbox.width * scale);
            const sh = Math.max(10, s.bbox.height * scale);
            const ff = getCssFontFamily(s.font_name);
            const isMulti = (s.text || '').includes('\n');
            let baseSize = s.font_size || 12;
            if (!isMulti && !s._styleOverridden && s.bbox.height > 0 && baseSize > s.bbox.height * 0.9) {
              baseSize = Math.max(5.5, s.bbox.height * 0.78);
            }
            const fsz = Math.max(5, baseSize * scale);
            const rot = s.rotation ? `transform:rotate(${s.rotation}deg);` : '';
            const blurCss = s.blur && page.has_blur ? `filter:blur(${Math.min(0.6, s.blur * 0.25)}px);` : '';
            const align = s.alignment === 'center' ? 'center' : s.alignment === 'right' ? 'flex-end' : 'flex-start';
            const widthCss = isMulti ? `width:${sw}px;min-height:${sh}px;` : `min-width:${sw}px;height:${sh}px;`;
            patchHtml += `<div class="live-text-patch${isMulti ? ' multiline' : ''}" style="left:${left}px;top:${top}px;${widthCss}font-family:${ff};font-size:${fsz}px;font-weight:${s.font_weight === 'bold' ? 700 : 400};font-style:${s.font_style === 'italic' ? 'italic' : 'normal'};color:${s.color || '#0F172A'};justify-content:${align};${rot}${blurCss}">${(s.text || '').replace(/</g, '&lt;')}</div>`;
          });
        });
      });
      patchLayer.innerHTML = patchHtml;
    }

    // Render instant frontend interactive objects (Watermark, Image, Signature, Stamp, QR, Shape, Annot, Ink)
    if (localLayer) {
      const pKey = String(state.currentPage);
      const localObjs = state.localObjects[pKey] || [];
      const allowObjClick = state.activeTool === 'select';
      localLayer.innerHTML = localObjs
        .map((o) => {
          const left = o.bbox.x * scale;
          const top = o.bbox.y * scale;
          const ow = Math.max(8, o.bbox.width * scale);
          const oh = Math.max(6, o.bbox.height * scale);
          const op = o.opacity ?? 1;
          const rot = o.rotation ? `transform:rotate(${o.rotation}deg);` : '';
          const pe = allowObjClick ? '' : 'pointer-events:none;';
          let inner = '';
          if (o.kind === 'watermark') {
            const fsz = Math.max(8, (o.fontSize || 44) * scale);
            inner = `<div class="live-wm-text" style="color:${o.color || '#64748B'};font-size:${fsz}px;">${(o.text || '').replace(/</g, '&lt;')}</div>`;
          } else if (o.kind === 'image') {
            inner = `<img src="${o.imageBase64}" alt="${(o.label || 'Object').replace(/"/g, '&quot;')}" draggable="false" />`;
          } else if (o.kind === 'shape') {
            const sw = (o.strokeWidth || 2) * scale;
            if (o.shapeType === 'circle') {
              inner = `<svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none"><ellipse cx="50" cy="50" rx="48" ry="48" stroke="${o.strokeColor || '#1558C9'}" stroke-width="${Math.max(1.5, sw)}" fill="${o.fillColor || 'none'}" vector-effect="non-scaling-stroke"/></svg>`;
            } else if (o.shapeType === 'line') {
              inner = `<svg width="100%" height="100%" viewBox="0 0 100 10" preserveAspectRatio="none"><line x1="0" y1="5" x2="100" y2="5" stroke="${o.strokeColor || '#1558C9'}" stroke-width="${Math.max(2, sw)}" vector-effect="non-scaling-stroke"/></svg>`;
            } else {
              inner = `<div style="width:100%;height:100%;border:${Math.max(1.5, sw)}px solid ${o.strokeColor || '#1558C9'};background:${o.fillColor || 'transparent'};border-radius:2px;"></div>`;
            }
          } else if (o.kind === 'annot') {
            if (o.annotType === 'highlight') {
              inner = `<div style="width:100%;height:100%;background:${o.color || '#D4FF24'};opacity:0.42;border-radius:2px;"></div>`;
            } else if (o.annotType === 'underline') {
              inner = `<div style="width:100%;height:100%;border-bottom:2px solid ${o.color || '#1558C9'};"></div>`;
            } else if (o.annotType === 'note') {
              inner = `<div class="live-note-pin" title="${(o.contents || '').replace(/"/g, '&quot;')}"><i data-lucide="message-square"></i></div>`;
            }
          } else if (o.kind === 'ink' && o.strokes?.length) {
            const bx = o.bbox.x;
            const by = o.bbox.y;
            const bw = Math.max(1, o.bbox.width);
            const bh = Math.max(1, o.bbox.height);
            const paths = o.strokes
              .map((st) => `<polyline fill="none" stroke="${o.color || '#1558C9'}" stroke-width="${o.strokeWidth || 2.5}" stroke-linecap="round" stroke-linejoin="round" points="${st.map((pt) => `${pt[0] - bx},${pt[1] - by}`).join(' ')}" />`)
              .join('');
            inner = `<svg width="100%" height="100%" viewBox="0 0 ${bw} ${bh}" preserveAspectRatio="none" style="overflow:visible">${paths}</svg>`;
          }
          return `<div class="live-obj-item" data-local-obj-id="${o.id}" style="left:${left}px;top:${top}px;width:${ow}px;height:${oh}px;opacity:${op};${rot}${pe}" title="${(o.label || 'Object').replace(/"/g, '&quot;')}">${inner}</div>`;
        })
        .join('');
    }

    let html = '';
    page.text_blocks.forEach((b) => {
      b.lines.forEach((l) => {
        l.spans.forEach((s) => {
          const isSel = state.selectedSpan?.id === s.id;
          const isEdit = state.editingSpanId === s.id;
          const left = s.bbox.x * scale;
          const top = s.bbox.y * scale;
          const sw = Math.max(10, s.bbox.width * scale);
          const sh = Math.max(12, s.bbox.height * scale);
          const rotStyle = s.rotation ? `transform:rotate(${s.rotation}deg);transform-origin:center center;` : '';
          if (isEdit) {
            html += `<div class="text-span-box selected" style="left:${left}px;top:${top}px;width:${sw}px;height:${sh}px;${rotStyle}">
              <input id="inline-edit-input" class="inline-editor-input" type="text" value="${s.text.replace(/"/g, '&quot;')}" style="font-family:${getCssFontFamily(s.font_name)};font-size:${Math.max(10, (s.font_size || 12) * scale)}px;color:${s.color || '#0F172A'};font-weight:${s.font_weight === 'bold' ? 700 : 400};font-style:${s.font_style === 'italic' ? 'italic' : 'normal'}" />
            </div>`;
          } else {
            html += `<div class="text-span-box ${isSel ? 'selected' : ''}" data-span-id="${s.id}" style="left:${left}px;top:${top}px;width:${sw}px;height:${sh}px;${rotStyle}" title="${s.text.replace(/"/g, '&quot;')}"></div>`;
          }
        });
      });
    });
    overlay.innerHTML = html;

    if (objOverlay) {
      const objs = getSelectableObjects(page);
      const allowClick = state.activeTool === 'select';
      objOverlay.innerHTML = objs
        .map((o) => {
          const isSel = state.selectedObject?.id === o.id;
          const left = o.bbox.x * scale;
          const top = o.bbox.y * scale;
          const ow = Math.max(14, o.bbox.width * scale);
          const oh = Math.max(14, o.bbox.height * scale);
          const pe = allowClick ? '' : 'pointer-events:none;';
          return `<div class="pdf-object-box ${isSel ? 'selected' : ''}" data-obj-id="${o.id}" style="left:${left}px;top:${top}px;width:${ow}px;height:${oh}px;${pe}" title="${(o.label || 'Embedded Object').replace(/"/g, '&quot;')} — Click to select / remove"></div>`;
        })
        .join('');
    }

    if (state.editingSpanId) {
      const inp = $('inline-edit-input');
      if (inp) {
        let _committed = false;
        let _blurArmed = false;
        setTimeout(() => { _blurArmed = true; }, 260);
        inp.focus();
        inp.select();
        const stop = (e) => e.stopPropagation();
        inp.addEventListener('mousedown', stop);
        inp.addEventListener('touchstart', stop, { passive: true });
        inp.addEventListener('click', stop);
        inp.onkeydown = (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            _committed = true;
            commitInlineEdit(inp.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            _committed = true;
            state.editingSpanId = null;
            renderCanvas();
          }
        };
        inp.onblur = () => {
          if (_committed || !_blurArmed) return;
          _committed = true;
          commitInlineEdit(inp.value);
        };
      }
    }

    updateFloatingToolbar(scale, w, h);
    updateObjectFloatingBar(scale, w, h);
    updateTextTransformBox(scale);
    updateObjectTransformBox(scale);
  }

  function getSelectableObjects(page) {
    if (!page) return [];
    const pageArea = Math.max(1, (page.width || 595) * (page.height || 842));
    const imgs = (page.images || [])
      .filter((im) => im && im.bbox && im.bbox.width >= 4 && im.bbox.height >= 4 && im.bbox.width * im.bbox.height < pageArea * 0.72)
      .map((im) => ({ ...im, _kind: 'image', label: im.label || 'Embedded Image' }));
    const annots = (page.annotations || [])
      .filter((an) => an && an.bbox && an.bbox.width >= 2 && an.bbox.height >= 2)
      .map((an) => {
        const t = (an.annot_type || 'annotation').toLowerCase();
        const nice = t === 'ink' ? 'Ink Drawing' : t === 'note' || t === 'text' ? 'Sticky Note' : t === 'rect' || t === 'square' ? 'Rectangle' : t === 'circle' ? 'Circle' : t === 'line' ? 'Line' : t.charAt(0).toUpperCase() + t.slice(1);
        return { ...an, _kind: 'annot', label: an.label || nice };
      });
    return [...imgs, ...annots];
  }

  function updateObjectFloatingBar(scale, sheetW, sheetH = 842) {
    const bar = $('obj-floating-bar');
    if (!bar) return;
    const activeObj = state.selectedLocalObj || state.selectedObject;
    if (!activeObj || state.pendingPlace || state.viewMode === 'original') {
      bar.classList.add('hidden');
      return;
    }
    const left = Math.max(6, Math.min(sheetW - 190, activeObj.bbox.x * scale));
    const aboveTop = activeObj.bbox.y * scale - (state.selectedLocalObj ? 74 : 44);
    const belowTop = Math.min(sheetH - 42, (activeObj.bbox.y + activeObj.bbox.height) * scale + 12);
    bar.style.left = `${left}px`;
    bar.style.top = `${aboveTop >= 6 ? aboveTop : belowTop}px`;
    $('obj-ft-label').textContent = activeObj.label || 'Object';
    bar.classList.remove('hidden');
  }

  function updateObjectTransformBox(scale) {
    const obox = $('obj-transform-box');
    if (!obox) return;
    const o = state.selectedLocalObj;
    if (!o || state.pendingPlace || state.viewMode === 'original') {
      obox.classList.add('hidden');
      return;
    }
    obox.style.left = `${o.bbox.x * scale}px`;
    obox.style.top = `${o.bbox.y * scale}px`;
    obox.style.width = `${Math.max(16, o.bbox.width * scale)}px`;
    obox.style.height = `${Math.max(12, o.bbox.height * scale)}px`;
    obox.style.transform = o.rotation ? `rotate(${o.rotation}deg)` : '';
    obox.classList.remove('transforming');
    $('ot-hud')?.classList.add('hidden');
    obox.classList.remove('hidden');
  }

  function updateTextTransformBox(scale) {
    const tbox = $('text-transform-box');
    if (!tbox) return;
    if (!state.selectedSpan || state.editingSpanId || state.pendingPlace || state.viewMode === 'original') {
      tbox.classList.add('hidden');
      return;
    }
    const s = state.selectedSpan;
    tbox.style.left = `${s.bbox.x * scale}px`;
    tbox.style.top = `${s.bbox.y * scale}px`;
    tbox.style.width = `${Math.max(12, s.bbox.width * scale)}px`;
    tbox.style.height = `${Math.max(14, s.bbox.height * scale)}px`;
    tbox.style.transform = s.rotation ? `rotate(${s.rotation}deg)` : '';
    tbox.classList.remove('transforming');
    $('tt-hud')?.classList.add('hidden');
    $('tt-live-preview')?.classList.add('hidden');
    tbox.classList.remove('hidden');
  }

  function updateFloatingToolbar(scale, sheetW, sheetH = 842) {
    const ft = $('floating-toolbar');
    if (!state.selectedSpan || state.editingSpanId || state.pendingPlace || state.viewMode === 'original') {
      ft.classList.add('hidden');
      return;
    }
    const s = state.selectedSpan;
    const left = Math.max(6, Math.min(sheetW - 265, s.bbox.x * scale));
    const aboveTop = s.bbox.y * scale - 78;
    const belowTop = Math.min(sheetH - 42, (s.bbox.y + s.bbox.height) * scale + 14);
    const top = aboveTop >= 8 ? aboveTop : belowTop;
    ft.style.left = `${left}px`;
    ft.style.top = `${top}px`;
    $('ft-size-val').textContent = `${Math.round(s.font_size || 12)}pt`;
    $('ft-color').value = s.color || '#0F172A';
    $('ft-bold').classList.toggle('active', s.font_weight === 'bold');
    $('ft-italic').classList.toggle('active', s.font_style === 'italic');
    ft.classList.remove('hidden');
  }

  function renderInspector() {
    const s = state.selectedSpan;
    const obj = state.selectedLocalObj || state.selectedObject;
    if (s) {
      $('inspector-badge').textContent = 'TEXT';
      $('insp-text-panel').classList.remove('hidden');
      $('insp-object-panel')?.classList.add('hidden');
      $('insp-page-panel').classList.add('hidden');
      $('insp-text-input').value = s.text;
      $('insp-char-count').textContent = `${s.text.length} chars`;
      const knownFonts = [
        'Helvetica', 'Times-Roman', 'Courier', 'Georgia', 'Calibri', 'Verdana', 'Trebuchet MS',
        'Garamond', 'Palatino', 'Rockwell', 'Playfair Display', 'Merriweather',
        'Space Grotesk', 'Poppins', 'Bahnschrift', 'Consolas', 'JetBrains Mono',
        'Impact', 'Copperplate', 'Stencil', 'Segoe Script', 'Ink Free', 'Dancing Script', 'Comic Sans MS',
      ];
      const fnRaw = s.font_name || '';
      const matchedOpt = knownFonts.find((f) => fnRaw.toLowerCase().includes(f.toLowerCase()));
      const activeFont = matchedOpt || (fnRaw.includes('Times') ? 'Times-Roman' : fnRaw.includes('Courier') ? 'Courier' : 'Helvetica');
      $('insp-font-family').value = activeFont;
      if ($('insp-font-preview')) {
        $('insp-font-preview').style.fontFamily = getCssFontFamily(activeFont);
        $('insp-font-preview').style.fontWeight = s.font_weight === 'bold' ? '700' : '400';
        $('insp-font-preview').style.fontStyle = s.font_style === 'italic' ? 'italic' : 'normal';
      }
      $('insp-font-size').value = Math.round((s.font_size || 12) * 10) / 10;
      $('insp-bold').classList.toggle('active', s.font_weight === 'bold');
      $('insp-italic').classList.toggle('active', s.font_style === 'italic');
      $('insp-color-picker').value = s.color || '#0F172A';
      $('insp-blur-range').value = s.blur ?? 0.4;
      $('insp-blur-val').textContent = `${Number(s.blur ?? 0.4).toFixed(1)} pt`;
      $('insp-coords').innerHTML = `
        <div class="coord-pill">X: <strong>${Math.round(s.bbox.x)} pt</strong></div>
        <div class="coord-pill">Y: <strong>${Math.round(s.bbox.y)} pt</strong></div>
        <div class="coord-pill">W: <strong>${Math.round(s.bbox.width)} pt</strong></div>
        <div class="coord-pill">H: <strong>${Math.round(s.bbox.height)} pt</strong></div>`;
    } else if (obj) {
      const isLocal = Boolean(state.selectedLocalObj);
      $('inspector-badge').textContent = obj.kind === 'watermark' ? 'WATERMARK' : 'OBJECT';
      $('insp-text-panel').classList.add('hidden');
      $('insp-page-panel').classList.add('hidden');
      $('insp-object-panel')?.classList.remove('hidden');
      $('insp-obj-name').textContent = obj.label || 'Embedded Object';
      $('insp-obj-coords').innerHTML = `
        <div class="coord-pill">X: <strong>${Math.round(obj.bbox.x)} pt</strong></div>
        <div class="coord-pill">Y: <strong>${Math.round(obj.bbox.y)} pt</strong></div>
        <div class="coord-pill">W: <strong>${Math.round(obj.bbox.width)} pt</strong></div>
        <div class="coord-pill">H: <strong>${Math.round(obj.bbox.height)} pt</strong></div>`;
      if ($('insp-obj-controls')) {
        $('insp-obj-controls').classList.toggle('hidden', !isLocal);
        if (isLocal) {
          const rot = Math.round(obj.rotation || 0);
          const op = obj.opacity ?? 1;
          $('insp-obj-rotate').value = rot;
          $('insp-obj-rotate-val').textContent = `${rot}°`;
          $('insp-obj-opacity').value = op;
          $('insp-obj-opacity-val').textContent = `${Math.round(op * 100)}%`;
        }
      }
      if ($('insp-wm-fields')) {
        const isWm = isLocal && obj.kind === 'watermark';
        $('insp-wm-fields').classList.toggle('hidden', !isWm);
        if (isWm) {
          $('insp-wm-text').value = obj.text || '';
          $('insp-wm-size').value = Math.round(obj.fontSize || 44);
          $('insp-wm-color').value = obj.color || '#64748B';
        }
      }
    } else {
      $('inspector-badge').textContent = 'PAGE';
      $('insp-text-panel').classList.add('hidden');
      $('insp-object-panel')?.classList.add('hidden');
      $('insp-page-panel').classList.remove('hidden');
      $('insp-filename').textContent = state.filename;
      $('insp-page-count').textContent = state.analysis?.page_count || 1;
      $('insp-file-size').textContent = formatBytes(Math.round(((state.currentPdfB64 || '').length * 3) / 4));
    }
  }

  function renderStatusBar() {
    const page = getActivePage();
    $('status-page-label').innerHTML = `Page <strong>${state.currentPage}</strong> / ${state.analysis?.page_count || 1}`;
    $('btn-prev-page').disabled = state.currentPage <= 1;
    $('btn-next-page').disabled = state.currentPage >= (state.analysis?.page_count || 1);
    if (page) $('status-dims').textContent = `${Math.round(page.width)} × ${Math.round(page.height)} pt`;
    const toolPill = $('active-tool-pill');
    if (toolPill) {
      const labels = {
        select: 'SELECT',
        edit_text: 'EDIT TEXT',
        add_text: 'ADD TEXT',
        draw: 'FREEHAND INK',
        highlight: 'HIGHLIGHT',
        underline: 'UNDERLINE',
        note: 'STICKY NOTE',
        shape: `SHAPE: ${(state.shapeType || 'rect').toUpperCase()}`,
        redact: 'REDACT',
      };
      toolPill.textContent = `TOOL: ${labels[state.activeTool] || state.activeTool.toUpperCase()}`;
    }
    const sel = $('select-zoom');
    if (![...sel.options].some((o) => Number(o.value) === state.zoom)) {
      const opt = document.createElement('option');
      opt.value = state.zoom;
      opt.textContent = `${state.zoom}%`;
      sel.appendChild(opt);
    }
    sel.value = String(state.zoom);
  }

  function setActiveTool(tool, shape = null) {
    state.activeTool = tool;
    if (shape) state.shapeType = shape;
    document.querySelectorAll('#tool-ribbon [data-tool]').forEach((p) => {
      const matchTool = p.dataset.tool === tool;
      const matchShape = tool !== 'shape' || !p.dataset.shape || p.dataset.shape === state.shapeType;
      p.classList.toggle('active', matchTool && matchShape);
    });
    renderCanvas();
    renderStatusBar();
  }

  function findSpanById(spanId) {
    const page = getActivePage();
    if (!page) return null;
    for (const b of page.text_blocks) {
      for (const l of b.lines) {
        for (const s of l.spans) {
          if (s.id === spanId) return s;
        }
      }
    }
    return null;
  }

  // =====================================================================
  // 7. STATELESS API HELPERS
  // =====================================================================
  async function postStatelessPdf(endpoint, payloadObj = null, extraFields = {}) {
    const fd = new FormData();
    fd.append('file', b64ToBlob(state.currentPdfB64), state.filename);
    if (payloadObj !== null) fd.append('payload', JSON.stringify(payloadObj));
    Object.entries(extraFields).forEach(([k, v]) => fd.append(k, v));
    const res = await fetch(`/api/stateless/${endpoint}`, { method: 'POST', body: fd });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `Error ${res.status}`);
    }
    return res.json();
  }

  // Instant Frontend Text Edit (0ms — zero backend roundtrip; baked on Save/Export)
  function applyTextEdit(span, newText, opts = {}) {
    if (!span) return;
    pushUndoSnapshot();

    if (!span._origBbox) span._origBbox = { ...span.bbox };
    if (span._origText === undefined) span._origText = span.text;

    if (
      (opts.font_name && opts.font_name !== (span.font_name || 'Helvetica')) ||
      (opts.font_weight && opts.font_weight !== (span.font_weight || 'normal')) ||
      (opts.font_style && opts.font_style !== (span.font_style || 'normal')) ||
      opts.font_color ||
      (opts.font_size !== undefined && Math.abs(Number(opts.font_size) - Number(span.font_size || 12)) > 0.25)
    ) {
      span._styleOverridden = true;
    } else {
      calibrateOcrSpan(span);
    }

    const pKey = String(state.currentPage);
    if (!span._isNew && !span._masked) {
      if (!state.localMasks[pKey]) state.localMasks[pKey] = [];
      state.localMasks[pKey].push({
        id: `mask_${span.id}_${Date.now()}`,
        bbox: { ...span._origBbox },
        color: samplePaperColor(span._origBbox),
      });
      span._masked = true;
    }

    if (opts.new_bbox) span.bbox = { ...opts.new_bbox };
    span.text = newText;
    if (opts.font_name !== undefined) span.font_name = opts.font_name;
    if (opts.font_size !== undefined) span.font_size = Number(opts.font_size);
    if (opts.font_color !== undefined) span.color = opts.font_color;
    if (opts.font_weight !== undefined) span.font_weight = opts.font_weight;
    if (opts.font_style !== undefined) span.font_style = opts.font_style;
    if (opts.alignment !== undefined) span.alignment = opts.alignment;
    if (opts.blur !== undefined) span.blur = Number(opts.blur);
    if (opts.rotation !== undefined) span.rotation = Number(opts.rotation);
    span._dirty = true;

    const page = getActivePage();
    if (page && state.ocrCache[pKey]) {
      state.ocrCache[pKey] = page.text_blocks;
    }

    state.editingSpanId = null;
    if (opts.clearSelection) state.selectedSpan = null;
    else state.selectedSpan = span;

    updateSyncBadge();
    scheduleAutoBackup();
    renderCanvas();
    renderInspector();
    renderStatusBar();
  }

  function commitInlineEdit(newVal) {
    const span = findSpanById(state.editingSpanId);
    state.editingSpanId = null;
    if (span && newVal !== span.text) {
      applyTextEdit(span, newVal, { clearSelection: true });
    } else {
      state.selectedSpan = null;
      renderCanvas();
      renderInspector();
    }
  }

  // Instant Frontend Text Erase (0ms)
  function eraseSpan(span) {
    if (!span) return;
    pushUndoSnapshot();
    const pKey = String(state.currentPage);
    if (!span._isNew) {
      const origBox = span._origBbox || span.bbox;
      if (!span._masked) {
        if (!state.localMasks[pKey]) state.localMasks[pKey] = [];
        state.localMasks[pKey].push({
          id: `mask_${span.id}_${Date.now()}`,
          bbox: { ...origBox },
          color: samplePaperColor(origBox),
        });
      }
      state.pendingDeletes.push({
        type: 'delete-element',
        payload: { page_number: state.currentPage, bbox: origBox, fill_white: true },
      });
    }
    const page = getActivePage();
    if (page) {
      page.text_blocks.forEach((b) =>
        b.lines.forEach((l) => { l.spans = l.spans.filter((s) => s.id !== span.id); })
      );
      if (state.ocrCache[pKey]) state.ocrCache[pKey] = page.text_blocks;
    }
    state.selectedSpan = null;
    updateSyncBadge();
    scheduleAutoBackup();
    renderCanvas();
    renderInspector();
    renderStatusBar();
  }

  function removeLocalObject(obj) {
    if (!obj) return;
    pushUndoSnapshot();
    const pKey = String(state.currentPage);
    state.localObjects[pKey] = (state.localObjects[pKey] || []).filter((o) => o.id !== obj.id);
    if (state.selectedLocalObj?.id === obj.id) state.selectedLocalObj = null;
    updateSyncBadge();
    scheduleAutoBackup();
    renderCanvas();
    renderInspector();
    renderStatusBar();
  }

  async function removeSelectedObject(obj, triggerBtn = null) {
    if (!obj) return;
    if (state.selectedLocalObj && state.selectedLocalObj.id === obj.id) {
      return removeLocalObject(obj);
    }
    await runLockedTask(triggerBtn, 'Removing...', null, async () => {
      pushUndoSnapshot();
      const isAnnot = obj._kind === 'annot' || Boolean(obj.annot_type);
      const endpoint = isAnnot ? 'remove-annotation' : 'remove-image';
      const data = await postStatelessPdf(endpoint, {
        page_number: state.currentPage,
        xref: obj.xref || obj.image_index || null,
        bbox: obj.bbox,
        annot_type: obj.annot_type || null,
      });
      state.currentPdfB64 = data.pdf_base64;
      const page = getActivePage();
      if (page) {
        page.preview_url = data.preview_data_url;
        if (isAnnot) {
          page.annotations = (page.annotations || []).filter(
            (an) => an.id !== obj.id && (!obj.xref || an.xref !== obj.xref)
          );
        } else {
          page.images = (page.images || []).filter(
            (im) => im.id !== obj.id && (!obj.image_index || im.image_index !== obj.image_index)
          );
        }
      }
      state.selectedObject = null;
      updateSyncBadge();
      await persistCurrentDoc();
      renderEditor();
    });
  }

  async function bakeImageTransform(obj) {
    const rot = Number(obj.rotation || 0);
    const op = obj.opacity ?? 1;
    if (Math.abs(rot) < 0.2 && op >= 0.99) {
      return { image_base64: obj.imageBase64, bbox: obj.bbox };
    }
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        const rad = (rot * Math.PI) / 180;
        const scale = 2;
        const w = obj.bbox.width * scale;
        const h = obj.bbox.height * scale;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const nw = Math.max(4, Math.ceil(w * cos + h * sin));
        const nh = Math.max(4, Math.ceil(w * sin + h * cos));
        const c = document.createElement('canvas');
        c.width = nw;
        c.height = nh;
        const ctx = c.getContext('2d');
        ctx.globalAlpha = op;
        ctx.translate(nw / 2, nh / 2);
        ctx.rotate(rad);
        ctx.drawImage(im, -w / 2, -h / 2, w, h);
        const cx = obj.bbox.x + obj.bbox.width / 2;
        const cy = obj.bbox.y + obj.bbox.height / 2;
        const wPt = nw / scale;
        const hPt = nh / scale;
        resolve({
          image_base64: c.toDataURL('image/png'),
          bbox: { x: cx - wPt / 2, y: cy - hPt / 2, width: wPt, height: hPt },
        });
      };
      im.onerror = () => resolve({ image_base64: obj.imageBase64, bbox: obj.bbox });
      im.src = obj.imageBase64;
    });
  }

  async function flushPendingEditsToBackend() {
    if (countPendingEdits() === 0) return false;
    const ops = [];

    for (const d of state.pendingDeletes) {
      ops.push(d);
    }

    for (const p of state.analysis?.pages || []) {
      for (const b of p.text_blocks || []) {
        for (const l of b.lines || []) {
          for (const s of l.spans || []) {
            if (!s._dirty) continue;
            if (s._isNew) {
              ops.push({
                type: 'add-text',
                payload: {
                  page_number: p.page_number,
                  text: s.text,
                  position: s.bbox,
                  font_name: s.font_name || 'Helvetica',
                  font_size: s.font_size || 14,
                  font_color: s.color || '#0F172A',
                  font_weight: s.font_weight || 'normal',
                  font_style: s.font_style || 'normal',
                  alignment: s.alignment || 'left',
                  rotation: s.rotation || 0,
                },
              });
            } else {
              ops.push({
                type: 'edit-text',
                payload: {
                  page_number: p.page_number,
                  target_bbox: s._origBbox || s.bbox,
                  original_text: s._origText ?? s.text,
                  new_text: s.text,
                  font_name: s.font_name || 'Helvetica',
                  font_size: s.font_size || 12,
                  font_color: s.color || '#0F172A',
                  font_weight: s.font_weight || 'normal',
                  font_style: s.font_style || 'normal',
                  alignment: s.alignment || 'left',
                  blur: s.blur ?? 0,
                  auto_match_font: !s._styleOverridden,
                  lock_font_size: true,
                  new_bbox: s.bbox,
                  rotation: s.rotation || 0,
                },
              });
            }
          }
        }
      }
    }

    for (const [pnoStr, arr] of Object.entries(state.localObjects || {})) {
      const pno = Number(pnoStr);
      for (const o of arr || []) {
        if (o.kind === 'watermark') {
          ops.push({
            type: 'watermark',
            payload: {
              text: o.text,
              color: o.color || '#64748B',
              opacity: o.opacity ?? 0.25,
              font_size: o.fontSize || 44,
              angle: o.rotation || 0,
              page_number: pno,
              bbox: o.bbox,
            },
          });
        } else if (o.kind === 'image') {
          const baked = await bakeImageTransform(o);
          ops.push({
            type: 'add-image',
            payload: { page_number: pno, bbox: baked.bbox, image_base64: baked.image_base64 },
          });
        } else if (o.kind === 'shape') {
          ops.push({
            type: 'add-shape',
            payload: {
              page_number: pno,
              shape_type: o.shapeType || 'rect',
              bbox: o.bbox,
              stroke_color: o.strokeColor || '#1558C9',
              fill_color: o.fillColor || null,
              stroke_width: o.strokeWidth || 2,
              opacity: o.opacity ?? 1,
            },
          });
        } else if (o.kind === 'annot') {
          ops.push({
            type: 'annotate',
            payload: {
              page_number: pno,
              annot_type: o.annotType,
              bbox: o.bbox,
              color: o.color || '#D4FF24',
              contents: o.contents || null,
            },
          });
        } else if (o.kind === 'ink') {
          const origBx = o._origBbox || o.bbox;
          const sx = o.bbox.width / Math.max(1, origBx.width);
          const sy = o.bbox.height / Math.max(1, origBx.height);
          const mappedStrokes = (o.strokes || []).map((st) =>
            st.map(([px, py]) => [o.bbox.x + (px - origBx.x) * sx, o.bbox.y + (py - origBx.y) * sy])
          );
          ops.push({
            type: 'draw-ink',
            payload: {
              page_number: pno,
              strokes: mappedStrokes,
              color: o.color || '#1558C9',
              width: o.strokeWidth || 2.5,
              opacity: o.opacity ?? 1,
            },
          });
        }
      }
    }

    if (!ops.length) return false;

    const fd = new FormData();
    fd.append('file', b64ToBlob(state.currentPdfB64), state.filename);
    fd.append('operations', JSON.stringify(ops));
    const res = await fetch('/api/stateless/commit-batch', { method: 'POST', body: fd });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    state.currentPdfB64 = data.pdf_base64;
    state.analysis = data.analysis;
    applyCachedOcrToAnalysis(state.analysis);
    state.localMasks = {};
    state.localObjects = {};
    state.pendingDeletes = [];
    state.selectedSpan = null;
    state.selectedLocalObj = null;
    state.selectedObject = null;
    updateSyncBadge();
    await persistCurrentDoc();
    return true;
  }

  // =====================================================================
  // 8. INTERACTIVE DRAG & RESIZE PLACEMENT (Signature, Stamp, QR, Image)
  // =====================================================================
  function startPlacement(imageBase64, widthPt = 160, heightPt = 70, label = 'Embedded Object') {
    const page = getActivePage();
    const pw = page?.width || 595;
    const ph = page?.height || 842;
    state.pendingPlace = {
      imageBase64,
      label,
      x: Math.round((pw - widthPt) / 2),
      y: Math.round((ph - heightPt) / 3),
      width: widthPt,
      height: heightPt,
    };
    state.selectedSpan = null;
    state.selectedObject = null;
    state.selectedLocalObj = null;
    state.editingSpanId = null;
    renderCanvas();
    renderInspector();
  }

  function bindDraggableHandlers() {
    const box = $('draggable-box');
    const handle = $('drag-resize-handle');
    let mode = null; // 'drag' | 'resize'
    let startX = 0, startY = 0, origX = 0, origY = 0, origW = 0, origH = 0;

    const getClient = (ev) => (ev.touches ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY } : { x: ev.clientX, y: ev.clientY });

    const onStart = (ev, m) => {
      if (!state.pendingPlace) return;
      ev.preventDefault();
      ev.stopPropagation();
      mode = m;
      const pt = getClient(ev);
      startX = pt.x; startY = pt.y;
      origX = state.pendingPlace.x; origY = state.pendingPlace.y;
      origW = state.pendingPlace.width; origH = state.pendingPlace.height;
    };

    box.addEventListener('mousedown', (e) => {
      if (e.target.closest('.drag-action-bar') || e.target === handle) return;
      onStart(e, 'drag');
    });
    box.addEventListener('touchstart', (e) => {
      if (e.target.closest('.drag-action-bar') || e.target === handle) return;
      onStart(e, 'drag');
    }, { passive: false });
    handle.addEventListener('mousedown', (e) => onStart(e, 'resize'));
    handle.addEventListener('touchstart', (e) => onStart(e, 'resize'), { passive: false });

    const onMove = (ev) => {
      if (!mode || !state.pendingPlace) return;
      const pt = getClient(ev);
      const scale = state.zoom / 100;
      const dx = (pt.x - startX) / scale;
      const dy = (pt.y - startY) / scale;
      const page = getActivePage();
      const maxW = page?.width || 595;
      const maxH = page?.height || 842;

      if (mode === 'drag') {
        state.pendingPlace.x = Math.max(0, Math.min(maxW - state.pendingPlace.width, origX + dx));
        state.pendingPlace.y = Math.max(0, Math.min(maxH - state.pendingPlace.height, origY + dy));
      } else if (mode === 'resize') {
        state.pendingPlace.width = Math.max(28, Math.min(maxW - origX, origW + dx));
        state.pendingPlace.height = Math.max(20, Math.min(maxH - origY, origH + dy));
      }
      box.style.left = `${state.pendingPlace.x * scale}px`;
      box.style.top = `${state.pendingPlace.y * scale}px`;
      box.style.width = `${state.pendingPlace.width * scale}px`;
      box.style.height = `${state.pendingPlace.height * scale}px`;
    };

    const onEnd = () => { mode = null; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);

    const cancelPlacement = () => { state.pendingPlace = null; renderCanvas(); renderInspector(); };
    $('btn-place-cancel').onclick = cancelPlacement;
    if ($('drag-btn-cancel')) {
      $('drag-btn-cancel').onmousedown = (e) => e.stopPropagation();
      $('drag-btn-cancel').onclick = (e) => { e.stopPropagation(); cancelPlacement(); };
    }
    const commitPlacement = () => {
      if (!state.pendingPlace) return;
      const p = state.pendingPlace;
      pushUndoSnapshot();
      const pKey = String(state.currentPage);
      if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
      const newObj = {
        id: `lobj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'image',
        label: p.label || 'Placed Object',
        imageBase64: p.imageBase64,
        bbox: { x: p.x, y: p.y, width: p.width, height: p.height },
        rotation: 0,
        opacity: 1,
      };
      state.localObjects[pKey].push(newObj);
      state.pendingPlace = null;
      state.selectedLocalObj = newObj;
      state.selectedSpan = null;
      state.selectedObject = null;
      setActiveTool('select');
      updateSyncBadge();
      scheduleAutoBackup();
      renderEditor();
    };
    $('btn-place-commit').onclick = commitPlacement;
    if ($('drag-btn-commit')) {
      $('drag-btn-commit').onmousedown = (e) => e.stopPropagation();
      $('drag-btn-commit').onclick = (e) => { e.stopPropagation(); commitPlacement(); };
    }
  }

  function bindObjectTransformHandlers() {
    const obox = $('obj-transform-box');
    const rotHandle = $('ot-rotate-handle');
    const hud = $('ot-hud');
    if (!obox) return;

    let mode = null; // 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'rotate'
    let sx = 0, sy = 0, rotCx = 0, rotCy = 0;
    let origBox = null, origSize = 44, origRot = 0, moved = false;
    let curBox = null, curSize = 44, curRot = 0;

    const getClient = (ev) => {
      if (ev.touches && ev.touches.length) return { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
      if (ev.changedTouches && ev.changedTouches.length) return { x: ev.changedTouches[0].clientX, y: ev.changedTouches[0].clientY };
      return { x: ev.clientX, y: ev.clientY };
    };

    obox.addEventListener('click', (e) => e.stopPropagation());

    const startObjTx = (ev, m) => {
      if (!state.selectedLocalObj || state.busyLock) return;
      ev.preventDefault();
      ev.stopPropagation();
      mode = m;
      moved = false;
      const pt = getClient(ev);
      sx = pt.x; sy = pt.y;
      const rect = obox.getBoundingClientRect();
      rotCx = rect.left + rect.width / 2;
      rotCy = rect.top + rect.height / 2;
      origBox = { ...state.selectedLocalObj.bbox };
      curBox = { ...origBox };
      origSize = state.selectedLocalObj.fontSize || 44;
      curSize = origSize;
      origRot = state.selectedLocalObj.rotation || 0;
      curRot = origRot;
      obox.classList.add('transforming');
      $('obj-floating-bar')?.classList.add('hidden');
    };

    obox.addEventListener('mousedown', (e) => {
      const cornerEl = e.target.closest('.corner-handle');
      if (cornerEl?.dataset?.corner) startObjTx(e, cornerEl.dataset.corner);
      else if (e.target === rotHandle || e.target.closest('#ot-rotate-handle')) startObjTx(e, 'rotate');
      else startObjTx(e, 'move');
    });
    obox.addEventListener('touchstart', (e) => {
      const cornerEl = e.target.closest('.corner-handle');
      if (cornerEl?.dataset?.corner) startObjTx(e, cornerEl.dataset.corner);
      else if (e.target === rotHandle || e.target.closest('#ot-rotate-handle')) startObjTx(e, 'rotate');
      else startObjTx(e, 'move');
    }, { passive: false });

    const onMove = (ev) => {
      if (!mode || !state.selectedLocalObj) return;
      if (ev.cancelable) ev.preventDefault();
      const pt = getClient(ev);
      const scale = state.zoom / 100;
      const dx = (pt.x - sx) / scale;
      const dy = (pt.y - sy) / scale;
      if (Math.abs(pt.x - sx) > 2 || Math.abs(pt.y - sy) > 2) moved = true;

      const page = getActivePage();
      const maxW = page?.width || 595;
      const maxH = page?.height || 842;
      let hudText = '';

      if (mode === 'move') {
        curBox.x = Math.round(Math.max(-origBox.width * 0.4, Math.min(maxW - origBox.width * 0.6, origBox.x + dx)) * 10) / 10;
        curBox.y = Math.round(Math.max(-origBox.height * 0.4, Math.min(maxH - origBox.height * 0.6, origBox.y + dy)) * 10) / 10;
        hudText = `x:${Math.round(curBox.x)} y:${Math.round(curBox.y)}`;
      } else if (mode === 'rotate') {
        let ang = Math.atan2(pt.y - rotCy, pt.x - rotCx) * (180 / Math.PI) + 90;
        while (ang > 180) ang -= 360;
        while (ang < -180) ang += 360;
        curRot = Math.round(ang);
        if (!ev.shiftKey) {
          for (const snap of [0, 45, 90, 135, 180, -45, -90, -135, -180]) {
            if (Math.abs(curRot - snap) <= 3) { curRot = snap === -180 ? 180 : snap; break; }
          }
        }
        hudText = `${curRot}°`;
      } else {
        const rawW = mode.includes('e') ? origBox.width + dx : origBox.width - dx;
        const rawH = mode.includes('s') ? origBox.height + dy : origBox.height - dy;
        const sX = rawW / Math.max(16, origBox.width);
        const sY = rawH / Math.max(12, origBox.height);
        const ratio = Math.max(0.25, Math.min(4.5, Math.abs(sX - 1) >= Math.abs(sY - 1) ? sX : sY));
        const nw = Math.round(Math.max(18, origBox.width * ratio) * 10) / 10;
        const nh = Math.round(Math.max(12, origBox.height * ratio) * 10) / 10;
        const nx = mode.includes('w') ? origBox.x + (origBox.width - nw) : origBox.x;
        const ny = mode.includes('n') ? origBox.y + (origBox.height - nh) : origBox.y;
        curBox = {
          x: Math.round(nx * 10) / 10,
          y: Math.round(ny * 10) / 10,
          width: nw,
          height: nh,
        };
        curSize = Math.round(Math.max(10, Math.min(140, origSize * ratio)) * 10) / 10;
        hudText = `${Math.round(nw)}×${Math.round(nh)}`;
      }

      obox.style.left = `${curBox.x * scale}px`;
      obox.style.top = `${curBox.y * scale}px`;
      obox.style.width = `${Math.max(16, curBox.width * scale)}px`;
      obox.style.height = `${Math.max(12, curBox.height * scale)}px`;
      obox.style.transform = curRot ? `rotate(${curRot}deg)` : '';

      // Live visual sync on the actual element underneath
      const liveEl = document.querySelector(`[data-local-obj-id="${state.selectedLocalObj.id}"]`);
      if (liveEl) {
        liveEl.style.left = `${curBox.x * scale}px`;
        liveEl.style.top = `${curBox.y * scale}px`;
        liveEl.style.width = `${Math.max(8, curBox.width * scale)}px`;
        liveEl.style.height = `${Math.max(6, curBox.height * scale)}px`;
        liveEl.style.transform = curRot ? `rotate(${curRot}deg)` : '';
        if (state.selectedLocalObj.kind === 'watermark') {
          const wmTxt = liveEl.querySelector('.live-wm-text');
          if (wmTxt) wmTxt.style.fontSize = `${Math.max(8, curSize * scale)}px`;
        }
      }

      if (hud && hudText) {
        hud.textContent = hudText;
        hud.classList.remove('hidden');
      }
    };

    const onEnd = () => {
      if (!mode) return;
      const obj = state.selectedLocalObj;
      const didMove = moved && obj;
      mode = null;
      obox.classList.remove('transforming');
      hud?.classList.add('hidden');
      state.transformLockUntil = Date.now() + 300;
      if (didMove) {
        pushUndoSnapshot();
        obj.bbox = { ...curBox };
        obj.rotation = curRot;
        if (obj.kind === 'watermark') obj.fontSize = curSize;
        updateSyncBadge();
        scheduleAutoBackup();
        renderEditor();
      } else {
        updateObjectFloatingBar(state.zoom / 100, $('pdf-sheet')?.clientWidth || 595, $('pdf-sheet')?.clientHeight || 842);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);
  }

  function bindTextTransformHandlers() {
    const tbox = $('text-transform-box');
    const rotHandle = $('tt-rotate-handle');
    const hud = $('tt-hud');
    const preview = $('tt-live-preview');
    if (!tbox) return;

    let mode = null; // 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'rotate'
    let sx = 0, sy = 0, rotCx = 0, rotCy = 0;
    let origBox = null, origSize = 12, origRot = 0, moved = false;
    let curBox = null, curSize = 12, curRot = 0;

    const getClient = (ev) => {
      if (ev.touches && ev.touches.length) return { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
      if (ev.changedTouches && ev.changedTouches.length) return { x: ev.changedTouches[0].clientX, y: ev.changedTouches[0].clientY };
      return { x: ev.clientX, y: ev.clientY };
    };

    tbox.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    tbox.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (state.selectedSpan) {
        state.editingSpanId = state.selectedSpan.id;
        renderCanvas();
      }
    });

    const syncLiveOverlay = (scale, hudText) => {
      tbox.style.left = `${curBox.x * scale}px`;
      tbox.style.top = `${curBox.y * scale}px`;
      tbox.style.width = `${Math.max(14, curBox.width * scale)}px`;
      tbox.style.height = `${Math.max(12, curBox.height * scale)}px`;
      tbox.style.transform = curRot ? `rotate(${curRot}deg)` : '';

      if (preview && state.selectedSpan) {
        const s = state.selectedSpan;
        preview.textContent = s.text;
        preview.style.fontSize = `${Math.max(6, curSize * scale)}px`;
        preview.style.color = s.color || '#0F172A';
        preview.style.fontWeight = s.font_weight === 'bold' ? '700' : '400';
        preview.style.fontStyle = s.font_style === 'italic' ? 'italic' : 'normal';
        preview.style.fontFamily = getCssFontFamily(s.font_name);
        preview.classList.remove('hidden');
      }
      if (hud && hudText) {
        hud.textContent = hudText;
        hud.classList.remove('hidden');
      }
    };

    const startTransform = (ev, m) => {
      if (!state.selectedSpan || state.busyLock) return;
      if (ev.type === 'mousedown') ev.preventDefault();
      ev.stopPropagation();
      mode = m;
      moved = false;
      const pt = getClient(ev);
      sx = pt.x; sy = pt.y;
      const rect = tbox.getBoundingClientRect();
      rotCx = rect.left + rect.width / 2;
      rotCy = rect.top + rect.height / 2;

      origBox = { ...state.selectedSpan.bbox };
      curBox = { ...origBox };
      origSize = state.selectedSpan.font_size || 12;
      curSize = origSize;
      origRot = state.selectedSpan.rotation || 0;
      curRot = origRot;
      tbox.classList.add('transforming');
      $('floating-toolbar')?.classList.add('hidden');
    };

    tbox.addEventListener('mousedown', (e) => {
      const cornerEl = e.target.closest('.corner-handle');
      if (cornerEl?.dataset?.corner) startTransform(e, cornerEl.dataset.corner);
      else if (e.target === rotHandle || e.target.closest('#tt-rotate-handle')) startTransform(e, 'rotate');
      else startTransform(e, 'move');
    });
    let _lastBoxTap = 0;
    tbox.addEventListener('touchend', (e) => {
      if (moved) return;
      if (e.target.closest('.corner-handle') || e.target.closest('#tt-rotate-handle')) return;
      const now = Date.now();
      if (now - _lastBoxTap < 360 && state.selectedSpan) {
        e.preventDefault();
        e.stopPropagation();
        state.editingSpanId = state.selectedSpan.id;
        renderCanvas();
      }
      _lastBoxTap = now;
    });

    tbox.addEventListener('touchstart', (e) => {
      const cornerEl = e.target.closest('.corner-handle');
      if (cornerEl?.dataset?.corner) startTransform(e, cornerEl.dataset.corner);
      else if (e.target === rotHandle || e.target.closest('#tt-rotate-handle')) startTransform(e, 'rotate');
      else startTransform(e, 'move');
    }, { passive: true });

    const onMove = (ev) => {
      if (!mode || !state.selectedSpan) return;
      if (ev.cancelable) ev.preventDefault();
      const pt = getClient(ev);
      const scale = state.zoom / 100;
      const dx = (pt.x - sx) / scale;
      const dy = (pt.y - sy) / scale;
      if (Math.abs(pt.x - sx) > 2 || Math.abs(pt.y - sy) > 2) moved = true;

      const page = getActivePage();
      const maxW = page?.width || 595;
      const maxH = page?.height || 842;
      let hudText = '';

      if (mode === 'move') {
        curBox.x = Math.round(Math.max(0, Math.min(maxW - origBox.width, origBox.x + dx)) * 10) / 10;
        curBox.y = Math.round(Math.max(0, Math.min(maxH - origBox.height, origBox.y + dy)) * 10) / 10;
        hudText = `x:${Math.round(curBox.x)} y:${Math.round(curBox.y)}`;
      } else if (mode === 'rotate') {
        let ang = Math.atan2(pt.y - rotCy, pt.x - rotCx) * (180 / Math.PI) + 90;
        while (ang > 180) ang -= 360;
        while (ang < -180) ang += 360;
        curRot = Math.round(ang);
        if (!ev.shiftKey) {
          for (const snap of [0, 45, 90, 135, 180, -45, -90, -135, -180]) {
            if (Math.abs(curRot - snap) <= 2) { curRot = snap === -180 ? 180 : snap; break; }
          }
        }
        hudText = `${curRot}°`;
      } else {
        // 4-Corner Proportional Resize: anchors opposite corner and scales box + font_size cleanly
        const rawW = mode.includes('e') ? origBox.width + dx : origBox.width - dx;
        const rawH = mode.includes('s') ? origBox.height + dy : origBox.height - dy;
        const sX = rawW / Math.max(12, origBox.width);
        const sY = rawH / Math.max(8, origBox.height);
        const rawScale = Math.abs(sX - 1) >= Math.abs(sY - 1) ? sX : sY;
        const ratio = Math.max(0.45, Math.min(4.5, rawScale));

        const nw = Math.round(Math.max(16, origBox.width * ratio) * 10) / 10;
        const nh = Math.round(Math.max(10, origBox.height * ratio) * 10) / 10;
        const nx = mode.includes('w') ? origBox.x + (origBox.width - nw) : origBox.x;
        const ny = mode.includes('n') ? origBox.y + (origBox.height - nh) : origBox.y;

        curBox = {
          x: Math.round(Math.max(0, Math.min(maxW - nw, nx)) * 10) / 10,
          y: Math.round(Math.max(0, Math.min(maxH - nh, ny)) * 10) / 10,
          width: nw,
          height: nh,
        };
        curSize = Math.round(Math.max(6, Math.min(96, origSize * ratio)) * 10) / 10;
        $('ft-size-val').textContent = `${Math.round(curSize)}pt`;
        hudText = `${Math.round(curSize)}pt`;
      }

      syncLiveOverlay(scale, hudText);
    };

    const onEnd = () => {
      if (!mode) return;
      const prevMode = mode;
      const span = state.selectedSpan;
      const shouldCommit = moved && span;
      mode = null;
      tbox.classList.remove('transforming');
      hud?.classList.add('hidden');
      preview?.classList.add('hidden');
      state.transformLockUntil = Date.now() + 350;

      if (shouldCommit) {
        const txOpts = { orig_bbox: origBox, new_bbox: curBox };
        if (['nw', 'ne', 'sw', 'se'].includes(prevMode)) txOpts.font_size = curSize;
        if (prevMode === 'rotate') txOpts.rotation = curRot;
        applyTextEdit(span, span.text, txOpts);
      } else {
        updateFloatingToolbar(state.zoom / 100, $('pdf-sheet')?.clientWidth || 595, $('pdf-sheet')?.clientHeight || 842);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);
  }

  // =====================================================================
  // 9. ZOOM, DRAWERS & COMMAND PALETTE
  // =====================================================================
  function setZoom(val) {
    state.zoom = Math.min(400, Math.max(25, Math.round(val)));
    renderCanvas();
    renderStatusBar();
    const toast = $('zoom-toast');
    toast.textContent = `${state.zoom}%`;
    toast.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.add('hidden'), 1000);
  }

  function closeDrawers() {
    $('left-sidebar').classList.remove('open');
    $('right-inspector').classList.remove('open');
    $('drawer-backdrop').classList.add('hidden');
  }

  // =====================================================================
  // 10. EVENT BINDINGS
  // =====================================================================
  function bindEvents() {
    bindDraggableHandlers();
    bindTextTransformHandlers();
    bindObjectTransformHandlers();

    $('save-badge').onclick = async () => {
      if (!state.docId || countPendingEdits() === 0) return;
      await runLockedTask(null, 'Baking PDF...', 'Saving all local edits into PDF...', async (tid) => {
        await flushPendingEditsToBackend();
        renderEditor();
        updateToast(tid, 'All edits baked into PDF!', 'success');
      });
    };

    $('btn-home').onclick = () => {
      if (_backupTimer) { clearTimeout(_backupTimer); _backupTimer = null; persistCurrentDoc(); }
      showDashboardView();
    };
    const isImageFile = (file) => {
      const name = (file?.name || '').toLowerCase();
      return (file?.type || '').startsWith('image/') || /\.(jpe?g|png|webp|bmp|tiff?)$/.test(name);
    };

    const handleUploadedFiles = async (fileList) => {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      const pdfFile = files.find((f) => (f.name || '').toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
      if (pdfFile) {
        const b64 = await fileToB64(pdfFile);
        await openNewPdfBytes(pdfFile.name, b64);
        return;
      }
      const imgFiles = files.filter(isImageFile);
      if (imgFiles.length) {
        await runLockedTask(null, 'Converting...', `Converting ${imgFiles.length} ${imgFiles.length === 1 ? 'image' : 'images'} to PDF...`, async (tid) => {
          const fd = new FormData();
          imgFiles.forEach((img) => fd.append('files', img));
          const res = await fetch('/api/stateless/image-to-pdf', { method: 'POST', body: fd });
          if (!res.ok) throw new Error(await res.text());
          const data = await res.json();
          updateToast(tid, 'Converted to PDF! Run Neural OCR anytime to edit text.', 'success', 3200);
          await openNewPdfBytes(data.filename, data.pdf_base64, data.analysis);
        });
        return;
      }
      if (window.OrbitOfficeRouter) {
        await window.OrbitOfficeRouter.openUploadedFile(files[0]);
        return;
      }
      showToast('Unsupported file format', 'error');
    };

    $('btn-choose-pdf').onclick = (e) => { e.stopPropagation(); $('input-pdf-upload').click(); };
    if ($('hero-drop-well')) {
      $('hero-drop-well').onclick = (e) => { e.stopPropagation(); $('input-pdf-upload').click(); };
    }
    $('input-pdf-upload').onchange = async (e) => {
      const files = e.target.files;
      if (!files || !files.length) return;
      await handleUploadedFiles(files);
      e.target.value = '';
    };

    $('btn-load-sample').onclick = async (e) => {
      e.stopPropagation();
      await runLockedTask($('btn-load-sample'), 'Loading...', null, async () => {
        const res = await fetch('/api/stateless/sample');
        if (!res.ok) throw new Error('Sample load failed');
        const data = await res.json();
        await openNewPdfBytes(data.filename, data.pdf_base64, data.analysis);
      });
    };

    const dz = $('dropzone');
    dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('dragover'); };
    dz.ondragleave = () => dz.classList.remove('dragover');
    dz.ondrop = async (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      await handleUploadedFiles(e.dataTransfer.files);
    };

    $('btn-clear-vault').onclick = async () => {
      const ok = await showConfirm({
        title: 'Clear Private Local Vault',
        subtitle: 'Browser IndexedDB Storage',
        message: 'Delete all locally stored PDFs from this browser? This cannot be undone.',
        confirmText: 'Clear Vault',
        danger: true,
      });
      if (ok) {
        await Vault.clearAll();
        loadVaultDashboard();
        showToast('Local vault cleared', 'success');
      }
    };

    if ($('vault-search')) {
      $('vault-search').oninput = (e) => {
        state.vaultQuery = e.target.value;
        renderDashboard();
      };
    }
    if ($('vault-filter-group')) {
      $('vault-filter-group').onclick = (e) => {
        const btn = e.target.closest('[data-vfilter]');
        if (!btn) return;
        state.vaultFilter = btn.dataset.vfilter;
        document.querySelectorAll('#vault-filter-group .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderDashboard();
      };
    }

    $('recent-grid').onclick = async (e) => {
      const delBtn = e.target.closest('[data-del-doc]');
      if (delBtn) {
        e.stopPropagation();
        const ok = await showConfirm({
          title: 'Remove Document',
          subtitle: 'Local Vault',
          message: 'Remove this PDF from your browser storage?',
          confirmText: 'Remove',
          danger: true,
        });
        if (ok) {
          await Vault.deleteDoc(delBtn.dataset.delDoc);
          loadVaultDashboard();
          showToast('Removed from local vault', 'success');
        }
        return;
      }
      const card = e.target.closest('[data-open-doc]');
      if (card) openVaultDocument(card.dataset.openDoc);
    };

    // Rename document title via custom prompt
    $('doc-title').onclick = async () => {
      const next = await showPrompt({
        title: 'Rename Document',
        subtitle: 'Updates local vault title',
        defaultValue: state.filename,
        confirmText: 'Rename',
      });
      if (next && next.trim()) {
        state.filename = next.trim();
        $('doc-title').textContent = state.filename;
        await persistCurrentDoc();
      }
    };

    // Mobile Drawers
    $('btn-toggle-left').onclick = () => { $('left-sidebar').classList.add('open'); $('drawer-backdrop').classList.remove('hidden'); };
    $('btn-toggle-right').onclick = () => { $('right-inspector').classList.add('open'); $('drawer-backdrop').classList.remove('hidden'); };
    $('btn-close-left').onclick = closeDrawers;
    $('btn-close-right').onclick = closeDrawers;
    $('drawer-backdrop').onclick = closeDrawers;

    // Sidebar Tabs & Page Operations
    document.querySelectorAll('[data-ltab]').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('[data-ltab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        $('sidebar-pages-pane').classList.toggle('hidden', btn.dataset.ltab !== 'pages');
        $('sidebar-layers-pane').classList.toggle('hidden', btn.dataset.ltab !== 'layers');
      };
    });

    async function runPageMutation(endpoint, fields, _msg, btn = null) {
      await runLockedTask(btn, 'Working...', null, async () => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const data = await postStatelessPdf(`pages/${endpoint}`, null, fields);
        state.currentPdfB64 = data.pdf_base64;
        state.analysis = data.analysis;
        applyCachedOcrToAnalysis(state.analysis);
        if (state.currentPage > state.analysis.page_count) state.currentPage = Math.max(1, state.analysis.page_count);
        state.selectedSpan = null;
        state.selectedObject = null;
        state.selectedLocalObj = null;
        await persistCurrentDoc();
        renderEditor();
      });
    }

    $('pages-list').onclick = async (e) => {
      const rot = e.target.closest('[data-rot-page]');
      const dup = e.target.closest('[data-dup-page]');
      const del = e.target.closest('[data-del-page]');
      const up = e.target.closest('[data-move-up]');
      const down = e.target.closest('[data-move-down]');
      const sel = e.target.closest('[data-select-page]');

      if (rot) { e.stopPropagation(); return runPageMutation('rotate', { page_number: rot.dataset.rotPage, degrees: 90 }, 'Rotating page...'); }
      if (dup) { e.stopPropagation(); return runPageMutation('duplicate', { page_number: dup.dataset.dupPage }, 'Duplicating page...'); }
      if (del) {
        e.stopPropagation();
        const ok = await showConfirm({ title: 'Delete Page', subtitle: `Page ${del.dataset.delPage}`, message: 'Remove this page from the PDF?', confirmText: 'Delete', danger: true });
        if (ok) return runPageMutation('delete', { page_numbers: JSON.stringify([Number(del.dataset.delPage)]) }, 'Deleting page...');
        return;
      }
      if (up || down) {
        e.stopPropagation();
        const idx = Number((up || down).dataset[up ? 'moveUp' : 'moveDown']);
        const order = state.analysis.pages.map((p) => p.page_number);
        const swap = up ? idx - 1 : idx + 1;
        [order[idx], order[swap]] = [order[swap], order[idx]];
        return runPageMutation('reorder', { new_order: JSON.stringify(order) }, 'Reordering pages...');
      }
      if (sel) {
        state.currentPage = Number(sel.dataset.selectPage);
        state.selectedSpan = null;
        state.selectedObject = null;
        state.selectedLocalObj = null;
        state.editingSpanId = null;
        closeDrawers();
        renderEditor();
      }
    };

    $('layers-list').onclick = (e) => {
      const delLocalBtn = e.target.closest('[data-del-local]');
      if (delLocalBtn) {
        e.stopPropagation();
        const localObj = (state.localObjects[String(state.currentPage)] || []).find((o) => o.id === delLocalBtn.dataset.delLocal);
        if (localObj) removeLocalObject(localObj);
        return;
      }
      const localBtn = e.target.closest('[data-layer-local]');
      if (localBtn) {
        const localObj = (state.localObjects[String(state.currentPage)] || []).find((o) => o.id === localBtn.dataset.layerLocal);
        if (localObj) {
          state.selectedLocalObj = localObj;
          state.selectedObject = null;
          state.selectedSpan = null;
          closeDrawers();
          renderEditor();
        }
        return;
      }
      const delObjBtn = e.target.closest('[data-del-obj]');
      if (delObjBtn) {
        e.stopPropagation();
        const page = getActivePage();
        const obj = getSelectableObjects(page).find((o) => o.id === delObjBtn.dataset.delObj);
        if (obj) removeSelectedObject(obj);
        return;
      }
      const objBtn = e.target.closest('[data-layer-obj]');
      if (objBtn) {
        const page = getActivePage();
        const obj = getSelectableObjects(page).find((o) => o.id === objBtn.dataset.layerObj);
        if (obj) {
          state.selectedObject = obj;
          state.selectedLocalObj = null;
          state.selectedSpan = null;
          closeDrawers();
          renderEditor();
        }
        return;
      }
      const btn = e.target.closest('[data-layer-span]');
      if (!btn) return;
      const span = findSpanById(btn.dataset.layerSpan);
      if (span) {
        state.selectedSpan = span;
        state.selectedObject = null;
        state.selectedLocalObj = null;
        closeDrawers();
        renderEditor();
      }
    };

    // Tool Rail Click & Floating Hover Tooltip
    $('tool-ribbon').onclick = (e) => {
      const pill = e.target.closest('[data-tool]');
      if (!pill) return;
      setActiveTool(pill.dataset.tool, pill.dataset.shape || null);
    };

    const railTip = document.createElement('div');
    railTip.className = 'rail-tooltip hidden';
    document.body.appendChild(railTip);

    $('tool-ribbon').addEventListener('mouseover', (e) => {
      const btn = e.target.closest('.rail-btn[data-tip]');
      if (!btn || window.innerWidth <= 1024) return;
      const r = btn.getBoundingClientRect();
      railTip.textContent = btn.dataset.tip;
      railTip.style.left = `${r.right + 10}px`;
      railTip.style.top = `${r.top + r.height / 2}px`;
      railTip.classList.remove('hidden');
    });
    $('tool-ribbon').addEventListener('mouseout', (e) => {
      if (!e.relatedTarget || !e.relatedTarget.closest?.('#tool-ribbon .rail-btn[data-tip]')) {
        railTip.classList.add('hidden');
      }
    });

    if ($('btn-toggle-pages-rail')) {
      $('btn-toggle-pages-rail').onclick = () => {
        const sb = $('left-sidebar');
        const collapsed = sb.classList.toggle('collapsed');
        $('btn-toggle-pages-rail').innerHTML = `<i data-lucide="${collapsed ? 'panel-left-open' : 'panel-left-close'}"></i>`;
        $('btn-toggle-pages-rail').dataset.tip = collapsed ? 'Expand Pages Drawer' : 'Collapse Pages Drawer';
        refreshIcons();
      };
    }

    $('view-mode-group').onclick = (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      state.viewMode = btn.dataset.view;
      document.querySelectorAll('#view-mode-group .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderCanvas();
    };

    // Text Overlay & Sheet Interactions
    $('text-overlay').onclick = async (e) => {
      const box = e.target.closest('[data-span-id]');
      if (!box) return;
      e.stopPropagation();
      const span = findSpanById(box.dataset.spanId);
      if (!span) return;

      if (state.activeTool === 'redact') {
        const ok = await showConfirm({
          title: 'Permanent Security Redaction',
          subtitle: 'Irreversible removal',
          message: `Permanently strip and mask "${span.text}"?`,
          confirmText: 'Redact Permanently',
          danger: true,
        });
        if (ok) {
          await runLockedTask(null, 'Redacting...', null, async () => {
            pushUndoSnapshot();
            const data = await postStatelessPdf('redact', { page_number: state.currentPage, bbox: span.bbox, fill_color: '#000000', remove_underlying_text: true });
            state.currentPdfB64 = data.pdf_base64;
            const page = getActivePage();
            if (page) {
              page.preview_url = data.preview_data_url;
              page.text_blocks.forEach((b) => b.lines.forEach((l) => { l.spans = l.spans.filter((s) => s.id !== span.id); }));
            }
            state.selectedSpan = null;
            await persistCurrentDoc();
            renderEditor();
          });
        }
        return;
      }

      if (state.activeTool === 'highlight' || state.activeTool === 'underline') {
        pushUndoSnapshot();
        const pKey = String(state.currentPage);
        if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
        const newAnnot = {
          id: `lobj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'annot',
          annotType: state.activeTool,
          label: state.activeTool === 'highlight' ? 'Highlight' : 'Underline',
          color: state.activeTool === 'highlight' ? '#D4FF24' : '#1558C9',
          bbox: { ...span.bbox },
          rotation: 0,
          opacity: 1,
        };
        state.localObjects[pKey].push(newAnnot);
        updateSyncBadge();
        persistCurrentDoc();
        renderEditor();
        return;
      }

      calibrateOcrSpan(span);
      state.selectedSpan = span;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.editingSpanId = state.activeTool === 'edit_text' ? span.id : null;
      renderCanvas();
      renderInspector();
      renderSidebar();
    };

    if ($('live-objects-layer')) {
      $('live-objects-layer').onclick = (e) => {
        const el = e.target.closest('[data-local-obj-id]');
        if (!el) return;
        e.stopPropagation();
        const localObj = (state.localObjects[String(state.currentPage)] || []).find((o) => o.id === el.dataset.localObjId);
        if (localObj) {
          state.selectedLocalObj = localObj;
          state.selectedObject = null;
          state.selectedSpan = null;
          state.editingSpanId = null;
          renderCanvas();
          renderInspector();
          renderSidebar();
        }
      };
    }

    $('object-overlay').onclick = (e) => {
      const box = e.target.closest('[data-obj-id]');
      if (!box) return;
      e.stopPropagation();
      const page = getActivePage();
      const obj = getSelectableObjects(page).find((o) => o.id === box.dataset.objId);
      if (obj) {
        state.selectedObject = obj;
        state.selectedLocalObj = null;
        state.selectedSpan = null;
        state.editingSpanId = null;
        renderCanvas();
        renderInspector();
        renderSidebar();
      }
    };

    $('obj-btn-delete').onclick = () => {
      if (state.selectedLocalObj) removeLocalObject(state.selectedLocalObj);
      else if (state.selectedObject) removeSelectedObject(state.selectedObject, $('obj-btn-delete'));
    };
    $('obj-btn-close').onclick = () => {
      state.selectedObject = null;
      state.selectedLocalObj = null;
      renderCanvas();
      renderInspector();
    };
    $('btn-remove-object').onclick = () => {
      if (state.selectedLocalObj) removeLocalObject(state.selectedLocalObj);
      else if (state.selectedObject) removeSelectedObject(state.selectedObject, $('btn-remove-object'));
    };

    // Inspector Live Object / Watermark Controls (0ms)
    if ($('insp-obj-rotate')) {
      $('insp-obj-rotate').oninput = (e) => {
        if (!state.selectedLocalObj) return;
        const val = Number(e.target.value);
        state.selectedLocalObj.rotation = val;
        $('insp-obj-rotate-val').textContent = `${val}°`;
        updateSyncBadge();
        renderCanvas();
      };
      $('insp-obj-rotate').onchange = () => persistCurrentDoc();
    }
    if ($('insp-obj-opacity')) {
      $('insp-obj-opacity').oninput = (e) => {
        if (!state.selectedLocalObj) return;
        const val = Number(e.target.value);
        state.selectedLocalObj.opacity = val;
        $('insp-obj-opacity-val').textContent = `${Math.round(val * 100)}%`;
        updateSyncBadge();
        renderCanvas();
      };
      $('insp-obj-opacity').onchange = () => persistCurrentDoc();
    }
    if ($('insp-wm-text')) {
      $('insp-wm-text').oninput = (e) => {
        if (!state.selectedLocalObj || state.selectedLocalObj.kind !== 'watermark') return;
        state.selectedLocalObj.text = e.target.value;
        state.selectedLocalObj.label = `Watermark: ${e.target.value || 'Watermark'}`;
        updateSyncBadge();
        renderCanvas();
      };
      $('insp-wm-text').onchange = () => { persistCurrentDoc(); renderSidebar(); };
    }
    if ($('insp-wm-size')) {
      $('insp-wm-size').oninput = (e) => {
        if (!state.selectedLocalObj || state.selectedLocalObj.kind !== 'watermark') return;
        const sz = Math.max(10, Math.min(140, Number(e.target.value) || 44));
        state.selectedLocalObj.fontSize = sz;
        state.selectedLocalObj.bbox.height = Math.max(24, sz * 1.35);
        state.selectedLocalObj.bbox.width = Math.max(90, (state.selectedLocalObj.text || 'WM').length * sz * 0.65);
        updateSyncBadge();
        renderCanvas();
      };
      $('insp-wm-size').onchange = () => persistCurrentDoc();
    }
    if ($('insp-wm-color')) {
      $('insp-wm-color').oninput = (e) => {
        if (!state.selectedLocalObj || state.selectedLocalObj.kind !== 'watermark') return;
        state.selectedLocalObj.color = e.target.value;
        updateSyncBadge();
        renderCanvas();
      };
      $('insp-wm-color').onchange = () => persistCurrentDoc();
    }
    if ($('btn-wm-apply-all-pages')) {
      $('btn-wm-apply-all-pages').onclick = () => {
        const wm = state.selectedLocalObj;
        if (!wm || wm.kind !== 'watermark') return;
        pushUndoSnapshot();
        (state.analysis?.pages || []).forEach((p) => {
          if (p.page_number === state.currentPage) return;
          const pKey = String(p.page_number);
          if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
          state.localObjects[pKey].push({
            ...wm,
            id: `lobj_wm_${p.page_number}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            bbox: { ...wm.bbox },
          });
        });
        updateSyncBadge();
        persistCurrentDoc();
        showToast(`Watermark applied across all ${state.analysis?.page_count || 1} pages!`, 'success');
      };
    }

    $('text-overlay').ondblclick = (e) => {
      const box = e.target.closest('[data-span-id]');
      if (!box) return;
      e.stopPropagation();
      const span = findSpanById(box.dataset.spanId);
      if (span) { calibrateOcrSpan(span); state.selectedSpan = span; state.editingSpanId = span.id; renderCanvas(); }
    };

    $('pdf-sheet').onclick = async (e) => {
      if (Date.now() < state.transformLockUntil) return;
      if (
        e.target.closest('[data-span-id]') ||
        e.target.closest('[data-obj-id]') ||
        e.target.closest('[data-local-obj-id]') ||
        e.target.closest('#text-transform-box') ||
        e.target.closest('#obj-transform-box') ||
        e.target.closest('#floating-toolbar') ||
        e.target.closest('#obj-floating-bar') ||
        e.target.closest('#draggable-box')
      ) return;
      if (state.activeTool === 'draw') return;

      const rect = $('pdf-sheet').getBoundingClientRect();
      const scale = state.zoom / 100;
      const x = (e.clientX - rect.left) / scale;
      const y = (e.clientY - rect.top) / scale;

      if (state.activeTool === 'add_text') {
        const txt = await showPrompt({ title: 'Insert Text Box', subtitle: 'Click anywhere on PDF', placeholder: 'Type your text...', defaultValue: 'New Text' });
        if (txt && txt.trim()) {
          pushUndoSnapshot();
          const cleanTxt = txt.trim();
          const estW = Math.max(54, Math.min(360, cleanTxt.length * 8.4));
          const box = { x, y, width: estW, height: 22 };
          const sid = `span_add_${Date.now()}`;
          const newSpan = {
            id: sid,
            text: cleanTxt,
            bbox: box,
            font_name: 'Helvetica',
            font_size: 14,
            font_weight: 'normal',
            font_style: 'normal',
            color: '#0F172A',
            blur: 0,
            rotation: 0,
            _isNew: true,
            _dirty: true,
          };
          const page = getActivePage();
          if (page) {
            if (!Array.isArray(page.text_blocks)) page.text_blocks = [];
            page.text_blocks.push({ id: `blk_add_${Date.now()}`, bbox: box, text: cleanTxt, is_ocr: false, lines: [{ id: `ln_add_${Date.now()}`, bbox: box, text: cleanTxt, spans: [newSpan] }] });
            if (state.ocrCache[String(state.currentPage)]) state.ocrCache[String(state.currentPage)] = page.text_blocks;
          }
          state.selectedSpan = newSpan;
          state.selectedLocalObj = null;
          state.selectedObject = null;
          setActiveTool('select');
          updateSyncBadge();
          persistCurrentDoc();
          renderEditor();
        }
        return;
      }

      if (state.activeTool === 'shape') {
        pushUndoSnapshot();
        const pKey = String(state.currentPage);
        if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
        const newShape = {
          id: `lobj_shp_${Date.now()}`,
          kind: 'shape',
          shapeType: state.shapeType,
          label: `Shape (${state.shapeType})`,
          bbox: { x, y, width: 130, height: state.shapeType === 'line' ? 10 : 60 },
          strokeColor: '#1558C9',
          fillColor: state.shapeType === 'line' ? null : 'rgba(21, 88, 201, 0.12)',
          strokeWidth: 2,
          rotation: 0,
          opacity: 1,
        };
        state.localObjects[pKey].push(newShape);
        state.selectedLocalObj = newShape;
        state.selectedSpan = null;
        state.selectedObject = null;
        setActiveTool('select');
        updateSyncBadge();
        persistCurrentDoc();
        renderEditor();
        return;
      }

      if (state.activeTool === 'note') {
        const contents = await showPrompt({ title: 'Sticky Note', subtitle: 'Add annotation comment', placeholder: 'Enter note...', defaultValue: 'Review this section' });
        if (contents && contents.trim()) {
          pushUndoSnapshot();
          const pKey = String(state.currentPage);
          if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
          const newNote = {
            id: `lobj_note_${Date.now()}`,
            kind: 'annot',
            annotType: 'note',
            label: `Note: ${contents.trim().slice(0, 18)}`,
            contents: contents.trim(),
            color: '#D4FF24',
            bbox: { x, y, width: 26, height: 26 },
            rotation: 0,
            opacity: 1,
          };
          state.localObjects[pKey].push(newNote);
          state.selectedLocalObj = newNote;
          state.selectedSpan = null;
          setActiveTool('select');
          updateSyncBadge();
          persistCurrentDoc();
          renderEditor();
        }
        return;
      }

      state.selectedSpan = null;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.editingSpanId = null;
      renderCanvas();
      renderInspector();
    };

    // Freehand Ink Draw (Instant 0ms)
    const sheet = $('pdf-sheet');
    const getPt = (ev) => {
      const rect = sheet.getBoundingClientRect();
      const scale = state.zoom / 100;
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return [(cx - rect.left) / scale, (cy - rect.top) / scale];
    };
    const startInk = (ev) => { if (state.activeTool === 'draw') { state.isDrawingInk = true; state.currentStroke = [getPt(ev)]; } };
    const moveInk = (ev) => {
      if (!state.isDrawingInk) return;
      state.currentStroke.push(getPt(ev));
      $('ink-svg').innerHTML = `<polyline fill="none" stroke="${state.inkColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${state.currentStroke.map((p) => `${p[0]},${p[1]}`).join(' ')}" />`;
    };
    const endInk = () => {
      if (!state.isDrawingInk) return;
      state.isDrawingInk = false;
      const stroke = state.currentStroke;
      state.currentStroke = [];
      $('ink-svg').innerHTML = '';
      if (stroke.length > 1) {
        pushUndoSnapshot();
        const xs = stroke.map((p) => p[0]);
        const ys = stroke.map((p) => p[1]);
        const minX = Math.min(...xs);
        const minY = Math.min(...ys);
        const maxX = Math.max(...xs);
        const maxY = Math.max(...ys);
        const box = { x: minX, y: minY, width: Math.max(8, maxX - minX), height: Math.max(8, maxY - minY) };
        const pKey = String(state.currentPage);
        if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
        state.localObjects[pKey].push({
          id: `lobj_ink_${Date.now()}`,
          kind: 'ink',
          label: 'Ink Stroke',
          strokes: [stroke],
          color: state.inkColor,
          strokeWidth: 2.5,
          bbox: { ...box },
          _origBbox: { ...box },
          rotation: 0,
          opacity: 1,
        });
        updateSyncBadge();
        persistCurrentDoc();
        renderEditor();
      }
    };
    sheet.addEventListener('mousedown', startInk);
    sheet.addEventListener('mousemove', moveInk);
    window.addEventListener('mouseup', endInk);
    sheet.addEventListener('touchstart', startInk, { passive: true });
    sheet.addEventListener('touchmove', moveInk, { passive: true });
    sheet.addEventListener('touchend', endInk);

    $('ink-color-dots').onclick = (e) => {
      const dot = e.target.closest('[data-color]');
      if (!dot) return;
      state.inkColor = dot.dataset.color;
      document.querySelectorAll('#ink-color-dots .color-dot').forEach((d) => d.classList.remove('active'));
      dot.classList.add('active');
    };

    // Floating Toolbar
    $('ft-edit').onclick = (e) => {
      e.stopPropagation();
      if (state.selectedSpan) {
        state.editingSpanId = state.selectedSpan.id;
        renderCanvas();
      }
    };
    $('ft-size-dec').onclick = () => state.selectedSpan && applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_size: Math.max(6, (state.selectedSpan.font_size || 12) - 1) });
    $('ft-size-inc').onclick = () => state.selectedSpan && applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_size: (state.selectedSpan.font_size || 12) + 1 });
    $('ft-bold').onclick = () => state.selectedSpan && applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_weight: state.selectedSpan.font_weight === 'bold' ? 'normal' : 'bold' });
    $('ft-italic').onclick = () => state.selectedSpan && applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_style: state.selectedSpan.font_style === 'italic' ? 'normal' : 'italic' });
    $('ft-color').onchange = (e) => state.selectedSpan && applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_color: e.target.value });
    $('ft-delete').onclick = () => state.selectedSpan && eraseSpan(state.selectedSpan);
    $('ft-close').onclick = () => { state.selectedSpan = null; renderCanvas(); renderInspector(); };

    // Inspector (Live instant updates on font, size, bold, italic, color)
    $('insp-text-input').oninput = (e) => { $('insp-char-count').textContent = `${e.target.value.length} chars`; };
    $('insp-blur-range').oninput = (e) => { $('insp-blur-val').textContent = `${Number(e.target.value).toFixed(1)} pt`; };
    $('insp-font-family').onchange = (e) => {
      if ($('insp-font-preview')) $('insp-font-preview').style.fontFamily = getCssFontFamily(e.target.value);
      if (state.selectedSpan) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_name: e.target.value });
    };
    $('insp-font-size').onchange = (e) => {
      const sz = parseFloat(e.target.value);
      if (state.selectedSpan && sz >= 5) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_size: sz });
    };
    $('insp-bold').onclick = () => {
      const next = $('insp-bold').classList.toggle('active') ? 'bold' : 'normal';
      if (state.selectedSpan) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_weight: next });
    };
    $('insp-italic').onclick = () => {
      const next = $('insp-italic').classList.toggle('active') ? 'italic' : 'normal';
      if (state.selectedSpan) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_style: next });
    };
    $('insp-color-picker').onchange = (e) => {
      if (state.selectedSpan) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_color: e.target.value });
    };
    $('insp-color-presets').onclick = (e) => {
      const dot = e.target.closest('[data-color]');
      if (!dot) return;
      $('insp-color-picker').value = dot.dataset.color;
      document.querySelectorAll('#insp-color-presets .color-dot').forEach((d) => d.classList.toggle('active', d === dot));
      if (state.selectedSpan) applyTextEdit(state.selectedSpan, state.selectedSpan.text, { font_color: dot.dataset.color });
    };
    $('insp-align-group').onclick = (e) => {
      const btn = e.target.closest('[data-align]');
      if (!btn) return;
      document.querySelectorAll('#insp-align-group .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    };
    $('btn-apply-text').onclick = () => {
      if (!state.selectedSpan) return;
      const align = document.querySelector('#insp-align-group .seg-btn.active')?.dataset.align || 'left';
      applyTextEdit(state.selectedSpan, $('insp-text-input').value, {
        font_name: $('insp-font-family').value,
        font_size: parseFloat($('insp-font-size').value) || 12,
        font_color: $('insp-color-picker').value,
        font_weight: $('insp-bold').classList.contains('active') ? 'bold' : 'normal',
        font_style: $('insp-italic').classList.contains('active') ? 'italic' : 'normal',
        alignment: align,
        blur: parseFloat($('insp-blur-range').value) || 0,
      }, $('btn-apply-text'));
    };
    $('btn-erase-text').onclick = () => state.selectedSpan && eraseSpan(state.selectedSpan, $('btn-erase-text'));

    // OCR Single & Batch OCR All
    const doRunOcr = async (btn) => {
      await runLockedTask(btn, 'Running OCR...', 'Extracting text & fonts with ORBIT Neural OCR...', async (tid) => {
        const data = await postStatelessPdf('ocr', null, { page_number: state.currentPage, lang: 'en' });
        const page = getActivePage();
        if (page && data.text_blocks?.length) {
          page.text_blocks = data.text_blocks;
          page.is_scanned = false;
          state.ocrCache[String(state.currentPage)] = data.text_blocks;
          await persistCurrentDoc();
        }
        renderEditor();
        updateToast(tid, `ORBIT Neural OCR detected ${data.blocks_detected} blocks!`, 'success');
      });
    };
    $('btn-ocr').onclick = () => doRunOcr($('btn-ocr'));
    $('btn-banner-ocr').onclick = () => doRunOcr($('btn-banner-ocr'));
    $('btn-insp-ocr').onclick = () => { closeDrawers(); doRunOcr($('btn-insp-ocr')); };

    $('btn-ocr-all').onclick = async () => {
      await runLockedTask($('btn-ocr-all'), 'Scanning All...', 'Batch running ORBIT Neural OCR across all pages...', async (tid) => {
        const data = await postStatelessPdf('ocr-all', null, { lang: 'en' });
        Object.entries(data.pages || {}).forEach(([pno, blocks]) => {
          const p = state.analysis?.pages?.find((pg) => String(pg.page_number) === pno);
          if (p && blocks.length) {
            p.text_blocks = blocks;
            p.is_scanned = false;
            state.ocrCache[pno] = blocks;
          }
        });
        await persistCurrentDoc();
        renderEditor();
        updateToast(tid, `Batch OCR completed on ${data.scanned_pages?.length || 0} pages!`, 'success');
      });
    };

    // ORBIT Clean Scan Enhancer
    const doCleanScan = async (btn) => {
      await runLockedTask(btn, 'Enhancing...', 'Removing shadows & sharpening ink...', async (tid) => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const data = await postStatelessPdf('clean-scan', null, { page_number: state.currentPage });
        state.currentPdfB64 = data.pdf_base64;
        const page = getActivePage();
        if (page) page.preview_url = data.preview_data_url;
        await persistCurrentDoc();
        renderEditor();
        updateToast(tid, 'Scan enhanced cleanly!', 'success');
      });
    };
    $('btn-clean-scan').onclick = () => doCleanScan($('btn-clean-scan'));
    $('btn-banner-clean').onclick = () => doCleanScan($('btn-banner-clean'));
    $('btn-insp-clean').onclick = () => { closeDrawers(); doCleanScan($('btn-insp-clean')); };

    // Compress PDF
    const doCompress = async (btn) => {
      await runLockedTask(btn, 'Compressing...', 'Optimizing PDF streams cleanly...', async (tid) => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const data = await postStatelessPdf('compress');
        state.currentPdfB64 = data.pdf_base64;
        await persistCurrentDoc();
        renderInspector();
        updateToast(tid, `Compressed! Saved ${data.saved_percent}% (${formatBytes(data.compressed_size)})`, 'success', 4000);
      });
    };
    $('btn-compress').onclick = () => doCompress($('btn-compress'));
    $('btn-insp-compress').onclick = () => doCompress($('btn-insp-compress'));

    // Page Buttons
    $('btn-insp-edit-mode').onclick = () => {
      setActiveTool('edit_text');
      closeDrawers();
    };
    $('btn-rotate-top').onclick = () => runPageMutation('rotate', { page_number: state.currentPage, degrees: 90 }, 'Rotating page...', $('btn-rotate-top'));
    $('btn-insp-rotate').onclick = () => runPageMutation('rotate', { page_number: state.currentPage, degrees: 90 }, 'Rotating page...', $('btn-insp-rotate'));
    $('btn-insp-dup').onclick = () => runPageMutation('duplicate', { page_number: state.currentPage }, 'Duplicating page...', $('btn-insp-dup'));
    $('btn-insp-del').onclick = async () => {
      if (state.analysis.page_count <= 1) return showToast('Cannot delete the only page', 'error');
      const ok = await showConfirm({ title: 'Delete Page', subtitle: `Page ${state.currentPage}`, message: 'Delete current page?', confirmText: 'Delete', danger: true });
      if (ok) runPageMutation('delete', { page_numbers: JSON.stringify([state.currentPage]) }, 'Deleting page...', $('btn-insp-del'));
    };
    $('btn-add-page-top').onclick = () => runPageMutation('insert-blank', { after_page: state.currentPage }, 'Inserting blank page...', $('btn-add-page-top'));
    $('btn-sidebar-blank').onclick = () => runPageMutation('insert-blank', { after_page: state.currentPage }, 'Inserting blank page...', $('btn-sidebar-blank'));

    // Merge PDF
    $('btn-merge-top').onclick = () => $('input-merge-pdf').click();
    $('input-merge-pdf').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      e.target.value = '';
      await runLockedTask($('btn-merge-top'), 'Merging...', `Merging "${f.name}"...`, async (tid) => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const fd = new FormData();
        fd.append('file', b64ToBlob(state.currentPdfB64), state.filename);
        fd.append('append_file', f);
        const res = await fetch('/api/stateless/pages/merge', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Merge failed');
        const data = await res.json();
        state.currentPdfB64 = data.pdf_base64;
        state.analysis = data.analysis;
        await persistCurrentDoc();
        renderEditor();
        updateToast(tid, `Merged "${f.name}"! Total ${data.analysis.page_count} pages`, 'success');
      });
    };

    // Split / Extract Pages
    $('btn-split-pdf').onclick = async () => {
      const spec = await showPrompt({
        title: 'Split / Extract Pages',
        subtitle: `Total ${state.analysis?.page_count || 1} pages`,
        placeholder: 'e.g. 1, 2-3',
        defaultValue: String(state.currentPage),
        confirmText: 'Extract & Download',
      });
      if (!spec || !spec.trim()) return;
      await runLockedTask($('btn-split-pdf'), 'Splitting...', `Extracting pages (${spec})...`, async (tid) => {
        await flushPendingEditsToBackend();
        const fd = new FormData();
        fd.append('file', b64ToBlob(state.currentPdfB64), state.filename);
        fd.append('pages_spec', spec.trim());
        const res = await fetch('/api/stateless/pages/split', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Invalid page range');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `extracted_${state.filename}`; a.click();
        URL.revokeObjectURL(url);
        updateToast(tid, 'Extracted PDF downloaded!', 'success');
      });
    };

    // Image Upload -> Draggable!
    $('btn-image').onclick = () => $('input-image-upload').click();
    $('input-image-upload').onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      e.target.value = '';
      const reader = new FileReader();
      reader.onload = () => startPlacement(reader.result, 180, 120, 'Image');
      reader.readAsDataURL(f);
    };

    // Instant Millisecond Undo / Redo (< 2ms — Zero Network Wait!)
    $('btn-undo').onclick = () => {
      if (!state.undoStack.length) return;
      state.redoStack.push({
        pdfB64: state.currentPdfB64,
        ocrCache: JSON.parse(JSON.stringify(state.ocrCache)),
        analysis: state.analysis ? JSON.parse(JSON.stringify(state.analysis)) : null,
        localMasks: JSON.parse(JSON.stringify(state.localMasks)),
        localObjects: JSON.parse(JSON.stringify(state.localObjects)),
        pendingDeletes: JSON.parse(JSON.stringify(state.pendingDeletes)),
        currentPage: state.currentPage,
      });
      const prev = state.undoStack.pop();
      state.currentPdfB64 = prev.pdfB64;
      state.ocrCache = prev.ocrCache;
      if (prev.analysis) state.analysis = prev.analysis;
      state.localMasks = prev.localMasks || {};
      state.localObjects = prev.localObjects || {};
      state.pendingDeletes = prev.pendingDeletes || [];
      state.currentPage = prev.currentPage || 1;
      state.selectedSpan = null;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.editingSpanId = null;
      updateHistoryButtons();
      updateSyncBadge();
      renderEditor();
      persistCurrentDoc();
    };

    $('btn-redo').onclick = () => {
      if (!state.redoStack.length) return;
      state.undoStack.push({
        pdfB64: state.currentPdfB64,
        ocrCache: JSON.parse(JSON.stringify(state.ocrCache)),
        analysis: state.analysis ? JSON.parse(JSON.stringify(state.analysis)) : null,
        localMasks: JSON.parse(JSON.stringify(state.localMasks)),
        localObjects: JSON.parse(JSON.stringify(state.localObjects)),
        pendingDeletes: JSON.parse(JSON.stringify(state.pendingDeletes)),
        currentPage: state.currentPage,
      });
      const nxt = state.redoStack.pop();
      state.currentPdfB64 = nxt.pdfB64;
      state.ocrCache = nxt.ocrCache;
      if (nxt.analysis) state.analysis = nxt.analysis;
      state.localMasks = nxt.localMasks || {};
      state.localObjects = nxt.localObjects || {};
      state.pendingDeletes = nxt.pendingDeletes || [];
      state.currentPage = nxt.currentPage || 1;
      state.selectedSpan = null;
      state.selectedObject = null;
      state.selectedLocalObj = null;
      state.editingSpanId = null;
      updateHistoryButtons();
      updateSyncBadge();
      renderEditor();
      persistCurrentDoc();
    };

    // StatusBar & Isolated Zoom
    $('btn-prev-page').onclick = () => { if (state.currentPage > 1) { state.currentPage--; state.selectedSpan = null; state.selectedObject = null; state.selectedLocalObj = null; renderEditor(); } };
    $('btn-next-page').onclick = () => { if (state.currentPage < state.analysis.page_count) { state.currentPage++; state.selectedSpan = null; state.selectedObject = null; state.selectedLocalObj = null; renderEditor(); } };
    $('btn-zoom-out').onclick = () => setZoom(state.zoom - 15);
    $('btn-zoom-in').onclick = () => setZoom(state.zoom + 15);
    $('select-zoom').onchange = (e) => setZoom(Number(e.target.value));
    $('btn-fit-width').onclick = () => setZoom(115);
    $('btn-fit-page').onclick = () => setZoom(85);
    $('canvas-area').addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(state.zoom + (e.deltaY < 0 ? 10 : -10)); }
    }, { passive: false });

    // Modal Closes
    document.querySelectorAll('.modal-close').forEach((b) => { b.onclick = () => $(b.dataset.close).classList.add('hidden'); });

    // SIGNATURE STUDIO (Draw + Type Cursive + Saved -> Draggable!)
    const sigCanvas = $('sig-canvas');
    const sigCtx = sigCanvas.getContext('2d');
    const getSigPt = (ev) => {
      const r = sigCanvas.getBoundingClientRect();
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return [(cx - r.left) * (sigCanvas.width / r.width), (cy - r.top) * (sigCanvas.height / r.height)];
    };

    function renderSavedSignatures() {
      const list = getSavedSignatures();
      $('sig-saved-list').innerHTML = list.length
        ? list
            .map(
              (src, i) => `
          <div class="saved-sig-card" data-use-sig="${i}">
            <img src="${src}" alt="Saved Signature" />
            <button type="button" class="saved-sig-del" data-del-saved-sig="${i}" title="Remove saved signature"><i data-lucide="x"></i></button>
          </div>`
            )
            .join('')
        : '<div class="muted-text" style="grid-column:1/-1;text-align:center;padding:24px">No saved signatures yet. Draw or type one!</div>';
      refreshIcons();
    }

    $('btn-sign').onclick = () => {
      sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
      state.sigHasInk = false;
      renderSavedSignatures();
      $('modal-signature').classList.remove('hidden');
    };

    $('sig-mode-tabs').onclick = (e) => {
      const btn = e.target.closest('[data-sigmode]');
      if (!btn) return;
      state.sigMode = btn.dataset.sigmode;
      document.querySelectorAll('#sig-mode-tabs .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('sig-draw-pane').classList.toggle('hidden', state.sigMode !== 'draw');
      $('sig-type-pane').classList.toggle('hidden', state.sigMode !== 'type');
      $('sig-saved-pane').classList.toggle('hidden', state.sigMode !== 'saved');
      $('btn-sig-save').classList.toggle('hidden', state.sigMode === 'saved');
    };

    $('sig-saved-list').onclick = (e) => {
      const delBtn = e.target.closest('[data-del-saved-sig]');
      if (delBtn) {
        e.stopPropagation();
        const idx = Number(delBtn.dataset.delSavedSig);
        const next = getSavedSignatures().filter((_, i) => i !== idx);
        localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
        renderSavedSignatures();
        return;
      }
      const card = e.target.closest('[data-use-sig]');
      if (!card) return;
      const list = getSavedSignatures();
      const src = list[Number(card.dataset.useSig)];
      if (src) {
        $('modal-signature').classList.add('hidden');
        startPlacement(src, 165, 62, 'Signature');
      }
    };

    sigCanvas.onmousedown = sigCanvas.ontouchstart = (ev) => {
      const [x, y] = getSigPt(ev);
      sigCtx.beginPath(); sigCtx.moveTo(x, y);
      sigCtx.strokeStyle = state.sigColor; sigCtx.lineWidth = 3; sigCtx.lineCap = 'round';
      state.sigDrawing = true; state.sigHasInk = true;
    };
    sigCanvas.onmousemove = sigCanvas.ontouchmove = (ev) => {
      if (!state.sigDrawing) return;
      const [x, y] = getSigPt(ev); sigCtx.lineTo(x, y); sigCtx.stroke();
    };
    window.addEventListener('mouseup', () => { state.sigDrawing = false; });
    sigCanvas.ontouchend = () => { state.sigDrawing = false; };
    $('sig-colors').onclick = (e) => { const d = e.target.closest('[data-color]'); if (d) state.sigColor = d.dataset.color; };
    $('btn-sig-clear').onclick = () => { sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height); state.sigHasInk = false; };

    $('btn-sig-save').onclick = async () => {
      if (state.sigMode === 'draw') {
        if (!state.sigHasInk) return showToast('Please draw your signature first', 'error');
        const b64 = sigCanvas.toDataURL('image/png');
        saveSignatureLocally(b64);
        $('modal-signature').classList.add('hidden');
        startPlacement(b64, 165, 62, 'Signature');
      } else if (state.sigMode === 'type') {
        const name = $('sig-type-input').value.trim();
        if (!name) return showToast('Enter your name to generate signature', 'error');
        await runLockedTask($('btn-sig-save'), 'Generating...', null, async () => {
          const fd = new FormData();
          fd.append('name', name);
          fd.append('color', state.sigColor);
          fd.append('style', $('sig-type-style').value);
          const res = await fetch('/api/stateless/type-signature', { method: 'POST', body: fd });
          const d = await res.json();
          saveSignatureLocally(d.image_base64);
          $('modal-signature').classList.add('hidden');
          startPlacement(d.image_base64, 175, 58, 'Signature');
        });
      }
    };

    // STAMP STUDIO
    $('btn-stamp').onclick = () => $('modal-stamp').classList.remove('hidden');
    const placeStamp = async (label, color, btn = null) => {
      await runLockedTask(btn, 'Creating...', null, async () => {
        const fd = new FormData();
        fd.append('label', label);
        fd.append('color', color);
        const res = await fetch('/api/stateless/stamp', { method: 'POST', body: fd });
        const d = await res.json();
        $('modal-stamp').classList.add('hidden');
        startPlacement(d.image_base64, 160, 56, `Stamp: ${label}`);
      });
    };
    $('stamp-presets').onclick = (e) => {
      const b = e.target.closest('.stamp-preset');
      if (b) placeStamp(b.dataset.label, b.dataset.color, b);
    };
    $('btn-stamp-custom').onclick = () => {
      const lbl = $('stamp-custom-label').value.trim();
      if (!lbl) return showToast('Enter custom stamp label', 'error');
      placeStamp(lbl, $('stamp-custom-color').value, $('btn-stamp-custom'));
    };

    // QR CODE STUDIO
    $('btn-qr').onclick = () => $('modal-qr').classList.remove('hidden');
    $('btn-qr-generate').onclick = async () => {
      const txt = $('qr-text').value.trim();
      if (!txt) return showToast('Enter URL or text for QR code', 'error');
      await runLockedTask($('btn-qr-generate'), 'Generating...', null, async () => {
        const fd = new FormData();
        fd.append('text', txt);
        fd.append('fill_color', $('qr-color').value);
        const res = await fetch('/api/stateless/qr', { method: 'POST', body: fd });
        const d = await res.json();
        $('modal-qr').classList.add('hidden');
        startPlacement(d.image_base64, 110, 110, 'QR Code');
      });
    };

    // INTERACTIVE WATERMARK (0ms — Move, Resize, Rotate freely!)
    $('btn-watermark').onclick = () => $('modal-watermark').classList.remove('hidden');
    if ($('wm-size')) $('wm-size').oninput = (e) => { $('wm-size-val').textContent = `${e.target.value}pt`; };
    if ($('wm-opacity')) $('wm-opacity').oninput = (e) => { $('wm-opacity-val').textContent = `${Math.round(Number(e.target.value) * 100)}%`; };
    if ($('wm-angle')) $('wm-angle').oninput = (e) => { $('wm-angle-val').textContent = `${e.target.value}°`; };

    $('btn-wm-apply').onclick = () => {
      const text = $('wm-text').value.trim();
      if (!text) return showToast('Enter watermark text', 'error');
      pushUndoSnapshot();
      const color = $('wm-color').value;
      const opacity = parseFloat($('wm-opacity').value) || 0.25;
      const fontSize = parseFloat($('wm-size')?.value || '48') || 48;
      const rotation = parseFloat($('wm-angle')?.value || '-45') || -45;
      const allPages = $('wm-all-pages') ? $('wm-all-pages').checked : true;

      const pagesToStamp = allPages ? (state.analysis?.pages || []) : [getActivePage()].filter(Boolean);
      let currentPageWm = null;
      pagesToStamp.forEach((p) => {
        const pw = p.width || 595;
        const ph = p.height || 842;
        const w = Math.max(120, Math.min(pw * 0.9, text.length * fontSize * 0.65));
        const h = Math.max(36, fontSize * 1.35);
        const wmObj = {
          id: `lobj_wm_${p.page_number}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'watermark',
          label: `Watermark: ${text}`,
          text,
          color,
          opacity,
          fontSize,
          rotation,
          bbox: { x: Math.round((pw - w) / 2), y: Math.round((ph - h) / 2), width: w, height: h },
        };
        const pKey = String(p.page_number);
        if (!state.localObjects[pKey]) state.localObjects[pKey] = [];
        state.localObjects[pKey].push(wmObj);
        if (p.page_number === state.currentPage) currentPageWm = wmObj;
      });

      $('modal-watermark').classList.add('hidden');
      if (currentPageWm) {
        state.selectedLocalObj = currentPageWm;
        state.selectedSpan = null;
        state.selectedObject = null;
      }
      setActiveTool('select');
      updateSyncBadge();
      persistCurrentDoc();
      renderEditor();
      showToast('Watermark placed! Drag, resize or rotate anytime.', 'success');
    };

    $('btn-page-nums').onclick = () => $('modal-page-nums').classList.remove('hidden');
    $('btn-pn-apply').onclick = async () => {
      await runLockedTask($('btn-pn-apply'), 'Numbering...', null, async () => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const data = await postStatelessPdf('page-numbers', null, { position: $('pn-pos').value, format_str: $('pn-fmt').value });
        state.currentPdfB64 = data.pdf_base64;
        state.analysis = data.analysis;
        applyCachedOcrToAnalysis(state.analysis);
        $('modal-page-nums').classList.add('hidden');
        await persistCurrentDoc();
        renderEditor();
      });
    };

    $('btn-header-footer').onclick = () => $('modal-hf').classList.remove('hidden');
    $('btn-hf-apply').onclick = async () => {
      const h = $('hf-header').value.trim();
      const f = $('hf-footer').value.trim();
      if (!h && !f) return showToast('Enter header or footer text', 'error');
      await runLockedTask($('btn-hf-apply'), 'Applying...', null, async () => {
        await flushPendingEditsToBackend();
        pushUndoSnapshot();
        const data = await postStatelessPdf('header-footer', null, { header_text: h, footer_text: f });
        state.currentPdfB64 = data.pdf_base64;
        state.analysis = data.analysis;
        applyCachedOcrToAnalysis(state.analysis);
        $('modal-hf').classList.add('hidden');
        await persistCurrentDoc();
        renderEditor();
      });
    };

    // ORBIT AI ASSISTANT (Crystal-Clear Scope, Modes & Individual Variant Apply)
    const AI_BTN_LABELS = {
      qa: 'Ask ORBIT AI',
      summarize: 'Summarize Text',
      enhance_blur: 'Fix & Reconstruct Scan Text',
      rewrite: 'Generate 3 Rewrites',
      grammar: 'Fix Spelling & Grammar',
      translate: 'Translate Text',
    };

    const syncAiModeUI = () => {
      document.querySelectorAll('#ai-tabs .ai-mode-card').forEach((b) => {
        b.classList.toggle('active', b.dataset.aitab === state.aiTab);
      });
      $('ai-lang-row').classList.toggle('hidden', state.aiTab !== 'translate');
      $('ai-qa-row').classList.toggle('hidden', state.aiTab !== 'qa');
      if ($('btn-ai-run-label')) {
        $('btn-ai-run-label').textContent = AI_BTN_LABELS[state.aiTab] || 'Run ORBIT AI';
      }
    };

    const getPageSpanItems = () => {
      const page = getActivePage();
      const items = [];
      (page?.text_blocks || []).forEach((b) => {
        (b.lines || []).forEach((l) => {
          (l.spans || []).forEach((s) => {
            if (s && (s.text || '').trim()) {
              items.push({ block: b, line: l, span: s });
            }
          });
        });
      });
      return items;
    };

    const applyAiOutputToDocument = (newText, alignedLines = null) => {
      const cleanOut = (newText || '').trim();
      if (!cleanOut && !alignedLines) return;

      if (state.selectedSpan) {
        applyTextEdit(state.selectedSpan, cleanOut);
        showToast('Applied with original font, color & style!', 'success');
        return;
      }

      const page = getActivePage();
      if (!page) return;
      const pKey = String(state.currentPage);
      const spanItems = getPageSpanItems();
      if (!spanItems.length) return showToast('No text spans on page to apply to.', 'error');

      pushUndoSnapshot();
      if (!state.localMasks[pKey]) state.localMasks[pKey] = [];

      const maskSpan = (sp) => {
        if (!sp._origBbox) sp._origBbox = { ...sp.bbox };
        if (sp._origText === undefined) sp._origText = sp.text;
        calibrateOcrSpan(sp);
        if (!sp._isNew && !sp._masked) {
          state.localMasks[pKey].push({
            id: `mask_${sp.id}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            bbox: { ...sp._origBbox },
            color: samplePaperColor(sp._origBbox),
          });
          sp._masked = true;
        }
      };

      // Best case: 1-to-1 indexed alignedLines from backend (every span stays at its EXACT original coordinates!)
      if (Array.isArray(alignedLines) && alignedLines.length === spanItems.length) {
        let changed = 0;
        for (let i = 0; i < spanItems.length; i++) {
          const sp = spanItems[i].span;
          const nextTxt = String(alignedLines[i] ?? '').trim();
          if (nextTxt && nextTxt !== sp.text) {
            maskSpan(sp);
            sp.text = nextTxt;
            sp._dirty = true;
            changed++;
          }
        }
        if (state.ocrCache[pKey]) state.ocrCache[pKey] = page.text_blocks;
        updateSyncBadge();
        scheduleAutoBackup();
        renderCanvas();
        renderInspector();
        renderStatusBar();
        showToast(`Updated ${changed} text ${changed === 1 ? 'item' : 'items'} in exact positions!`, 'success');
        return;
      }

      // Fallback when alignedLines not available (e.g. Rewrite): map per-block or per-line without deleting separate columns
      const outLines = cleanOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const pageLines = [];
      (page.text_blocks || []).forEach((b) => {
        (b.lines || []).forEach((l) => {
          const spans = (l.spans || []).filter((s) => s && (s.text || '').trim());
          if (spans.length) pageLines.push({ block: b, line: l, primary: spans[0], rest: spans.slice(1) });
        });
      });

      const pairCount = Math.min(pageLines.length, outLines.length);
      for (let i = 0; i < pairCount; i++) {
        const item = pageLines[i];
        const sp = item.primary;
        if (outLines[i] !== sp.text) {
          maskSpan(sp);
          sp.text = outLines[i];
          sp._dirty = true;
          item.line.text = outLines[i];
        }
      }

      if (state.ocrCache[pKey]) state.ocrCache[pKey] = page.text_blocks;
      updateSyncBadge();
      scheduleAutoBackup();
      renderCanvas();
      renderInspector();
      renderStatusBar();
      showToast('Applied to page preserving original font & position!', 'success');
    };

    const openAI = (preferredTab = null) => {
      const page = getActivePage();
      const pageText = (page?.text_blocks || []).map((b) => b.text).join('\n').trim();
      const hasSel = Boolean(state.selectedSpan?.text?.trim());
      state.aiScope = hasSel ? 'selection' : 'page';
      const sourceText = hasSel ? state.selectedSpan.text.trim() : pageText;
      const wordCount = sourceText ? sourceText.split(/\s+/).filter(Boolean).length : 0;

      if (preferredTab) state.aiTab = preferredTab;
      else if (hasSel && page?.has_blur) state.aiTab = 'enhance_blur';
      else if (hasSel) state.aiTab = 'rewrite';
      else state.aiTab = 'qa';

      $('ai-scope-badge').textContent = hasSel ? 'SELECTED TEXT' : `PAGE ${state.currentPage}`;
      $('ai-scope-meta').textContent = `${wordCount} ${wordCount === 1 ? 'word' : 'words'}`;
      $('ai-source-input').value = sourceText;
      $('ai-query').value = '';
      $('ai-input-drawer').classList.add('hidden');
      $('ai-empty-ocr-alert').classList.toggle('hidden', wordCount > 0);
      $('ai-result-box').classList.add('hidden');
      $('ai-result-box').innerHTML = '';
      syncAiModeUI();
      $('modal-ai').classList.remove('hidden');
    };

    $('btn-ai').onclick = $('btn-insp-ai').onclick = () => openAI(null);
    $('btn-enhance-blur').onclick = () => openAI('enhance_blur');

    if ($('btn-ai-toggle-input')) {
      $('btn-ai-toggle-input').onclick = () => {
        $('ai-input-drawer').classList.toggle('hidden');
      };
    }
    if ($('btn-ai-run-ocr')) {
      $('btn-ai-run-ocr').onclick = async () => {
        await doRunOcr($('btn-ai-run-ocr'));
        openAI(state.aiTab);
      };
    }

    $('ai-tabs').onclick = (e) => {
      const btn = e.target.closest('[data-aitab]');
      if (!btn) return;
      state.aiTab = btn.dataset.aitab;
      $('ai-query').value = '';
      $('ai-result-box').classList.add('hidden');
      $('ai-result-box').innerHTML = '';
      syncAiModeUI();
    };

    const runAiAction = async () => {
      const text = ($('ai-source-input').value || '').trim();
      if (!text) {
        return showToast('No text on this page yet — run Neural OCR or paste text in View/Edit Input.', 'error');
      }
      if (state.aiTab === 'qa' && !$('ai-query').value.trim()) {
        $('ai-query').value = 'Summarize the key details in this text';
      }

      const canApplyToDoc = ['enhance_blur', 'rewrite', 'grammar', 'translate'].includes(state.aiTab);
      const applyLabel = state.selectedSpan ? 'Apply to Selected Text' : 'Apply to Page (Keep Style)';

      await runLockedTask($('btn-ai-run'), 'Thinking...', null, async () => {
        const spanLines =
          state.aiScope === 'page' && ['enhance_blur', 'grammar', 'translate'].includes(state.aiTab)
            ? getPageSpanItems().map((x) => x.span.text)
            : null;
        const res = await fetch('/api/ai/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            task: state.aiTab,
            text,
            lines: spanLines,
            query: $('ai-query').value.trim(),
            target_lang: $('ai-lang').value,
          }),
        });
        const d = await res.json();
        const box = $('ai-result-box');
        box.classList.remove('hidden');

        if (d.variants && Array.isArray(d.variants)) {
          box.innerHTML = `
            <div class="field-label-row">
              <span class="lime-text">3 REWRITE OPTIONS</span>
              <span class="muted-text">${d.provider || 'ORBIT AI'}</span>
            </div>
            ${d.variants
              .map(
                (v, i) => `
              <div class="ai-variant-card">
                <div class="field-label-row">
                  <strong class="accent-text">${(v.style || `Option ${i + 1}`).replace(/</g, '&lt;')}</strong>
                  <div class="btn-row">
                    <button type="button" class="btn-secondary sm" data-aicopy="${i}">Copy</button>
                    <button type="button" class="btn-lime sm" data-aiapply="${i}">${applyLabel}</button>
                  </div>
                </div>
                <div style="white-space:pre-wrap;line-height:1.5">${String(v.text || '').replace(/</g, '&lt;')}</div>
              </div>`
              )
              .join('')}`;
          box.onclick = (ev) => {
            const cBtn = ev.target.closest('[data-aicopy]');
            const aBtn = ev.target.closest('[data-aiapply]');
            if (cBtn) {
              const txt = d.variants[Number(cBtn.dataset.aicopy)]?.text || '';
              navigator.clipboard.writeText(txt);
              showToast('Copied!', 'success', 1500);
            } else if (aBtn) {
              const txt = d.variants[Number(aBtn.dataset.aiapply)]?.text || '';
              $('modal-ai').classList.add('hidden');
              applyAiOutputToDocument(txt);
            }
          };
          return;
        }

        const out = d.enhanced_text || d.translated_text || d.corrected_text || d.summary || d.answer || '';
        box.innerHTML = `
          <div class="field-label-row">
            <span class="lime-text">ORBIT AI RESULT</span>
            <div class="btn-row">
              <button id="btn-ai-copy" type="button" class="btn-secondary sm">Copy</button>
              ${canApplyToDoc ? `<button id="btn-ai-apply-span" type="button" class="btn-lime sm">${applyLabel}</button>` : ''}
            </div>
          </div>
          <div style="white-space:pre-wrap;line-height:1.55;margin-top:4px">${out.replace(/</g, '&lt;')}</div>`;
        $('btn-ai-copy').onclick = () => { navigator.clipboard.writeText(out); showToast('Copied to clipboard!', 'success', 1600); };
        if ($('btn-ai-apply-span')) {
          $('btn-ai-apply-span').onclick = () => {
            $('modal-ai').classList.add('hidden');
            applyAiOutputToDocument(out, d.aligned_lines || null);
          };
        }
      });
    };

    $('btn-ai-run').onclick = runAiAction;
    document.querySelectorAll('.ai-chip').forEach((chip) => {
      chip.onclick = () => {
        $('ai-query').value = chip.dataset.aiprompt || chip.textContent;
        runAiAction();
      };
    });

    // EXPORT (Automatically bakes all instant local edits in 1 pass!)
    $('btn-export').onclick = () => {
      $('export-subtitle').textContent = `${state.filename} (${state.analysis.page_count} pages)`;
      $('modal-export').classList.remove('hidden');
    };
    $('export-format-group').onclick = (e) => {
      const card = e.target.closest('[data-fmt]');
      if (!card) return;
      state.exportFormat = card.dataset.fmt;
      document.querySelectorAll('#export-format-group .format-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
    };
    $('btn-do-export').onclick = async () => {
      await runLockedTask($('btn-do-export'), 'Exporting...', `Preparing ${state.exportFormat.toUpperCase()} download...`, async (tid) => {
        await flushPendingEditsToBackend();
        const fd = new FormData();
        fd.append('file', b64ToBlob(state.currentPdfB64), state.filename);
        fd.append('format', state.exportFormat);
        fd.append('optimize', $('exp-optimize').checked);
        fd.append('flatten_forms', $('exp-flatten').checked);
        fd.append('password', $('exp-password').value.trim());
        const res = await fetch('/api/stateless/export', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const ext = state.exportFormat === 'png' || state.exportFormat === 'jpg' ? 'zip' : state.exportFormat;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${state.filename.replace(/\.pdf$/i, '')}_orbit.${ext}`;
        a.click();
        URL.revokeObjectURL(url);
        $('modal-export').classList.add('hidden');
        renderEditor();
        updateToast(tid, 'Download started!', 'success');
      });
    };

    // Keyboard shortcuts (cleaned up)

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
      const anyModalOpen = Boolean(document.querySelector('.modal-overlay:not(.hidden)'));

      if (e.key === 'Escape') {
        if (state.pendingPlace) {
          state.pendingPlace = null;
          renderCanvas();
          renderInspector();
        } else if (anyModalOpen) {
          document.querySelectorAll('.modal-overlay:not(.hidden)').forEach((m) => m.classList.add('hidden'));
        }
      } else if (mod && state.docId && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom(state.zoom + 15);
      } else if (mod && state.docId && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        setZoom(state.zoom - 15);
      } else if (mod && state.docId && e.key === '0') {
        e.preventDefault();
        setZoom(100);
      } else if (mod && e.key.toLowerCase() === 'z' && state.docId && !inInput) {
        e.preventDefault();
        if (e.shiftKey) $('btn-redo').click();
        else $('btn-undo').click();
      } else if (mod && e.key.toLowerCase() === 'y' && state.docId && !inInput) {
        e.preventDefault();
        $('btn-redo').click();
      } else if (!mod && !inInput && !anyModalOpen && state.docId) {
        const k = e.key.toLowerCase();
        if (k === 'v') setActiveTool('select');
        else if (k === 't') setActiveTool('edit_text');
        else if (k === 'a') setActiveTool('add_text');
        else if (k === 'd') setActiveTool('draw');
        else if (k === 'h') setActiveTool('highlight');
        else if (k === 'u') setActiveTool('underline');
        else if (k === 'n') setActiveTool('note');
        else if (k === 'r') setActiveTool('redact');
        else if (e.key === 'Delete' || e.key === 'Backspace') {
          if (state.pendingPlace) {
            e.preventDefault();
            state.pendingPlace = null;
            renderCanvas();
            renderInspector();
          } else if (state.selectedLocalObj) {
            e.preventDefault();
            removeLocalObject(state.selectedLocalObj);
          } else if (state.selectedObject) {
            e.preventDefault();
            removeSelectedObject(state.selectedObject);
          }
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.docId && !inInput) {
        if (state.pendingPlace) {
          e.preventDefault();
          state.pendingPlace = null;
          renderCanvas();
          renderInspector();
        } else if (state.selectedLocalObj) {
          e.preventDefault();
          removeLocalObject(state.selectedLocalObj);
        } else if (state.selectedObject) {
          e.preventDefault();
          removeSelectedObject(state.selectedObject);
        }
      }
    });
  }

  // Expose shared bridge for Unified Office Studios (Word, Sheet, Slides, Code)
  window.ORBIT_STUDIO = {
    Vault,
    showToast,
    updateToast,
    showConfirm,
    showPrompt,
    runLockedTask,
    refreshIcons,
    showDashboardView,
    openNewPdfBytes,
    formatBytes,
    setSaveStatus,
    loadVaultDashboard,
    getActivePdfDocId: () => state.docId,
  };

  // Init
  bindEvents();
  refreshIcons();
  loadVaultDashboard();
})();
