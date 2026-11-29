(() => {
  const $ = (id) => document.getElementById(id);

  const StudioRouter = {
    activeCategory: null,
    activeHandler: null, // { undo, redo, exportDoc, getTextForAI, saveNow }

    deactivateAll() {
      this.activeCategory = null;
      this.activeHandler = null;
      ['word-studio-view', 'sheet-studio-view', 'slides-studio-view', 'code-studio-view'].forEach((id) => {
        const el = $(id);
        if (el) el.classList.add('hidden');
      });
    },

    activateStudio(category, filename, handler) {
      this.deactivateAll();
      this.activeCategory = category;
      this.activeHandler = handler;

      $('dashboard-view').classList.add('hidden');
      $('editor-view').classList.add('hidden');
      $('tool-ribbon').classList.add('hidden');
      $('statusbar').classList.add('hidden');
      $('dashboard-actions').classList.add('hidden');
      $('btn-toggle-left').classList.add('hidden');
      if ($('view-mode-group')) $('view-mode-group').classList.add('hidden');
      if ($('btn-toggle-right')) $('btn-toggle-right').classList.add('hidden');

      $('topbar-actions').classList.remove('hidden');
      $('doc-title-wrap').classList.remove('hidden');
      $('doc-title').textContent = filename;

      const tags = {
        word: 'OS // WORD',
        sheet: 'OS // SHEET',
        slides: 'OS // SLIDES',
        code: 'OS // CODE',
      };
      if ($('brand-mode-tag')) $('brand-mode-tag').textContent = tags[category] || 'OS // OFFICE';

      const viewMap = {
        word: 'word-studio-view',
        sheet: 'sheet-studio-view',
        slides: 'slides-studio-view',
        code: 'code-studio-view',
      };
      const target = $(viewMap[category]);
      if (target) target.classList.remove('hidden');

      window.ORBIT_STUDIO.setSaveStatus('LOCAL SYNC', 'saved');
      if (handler?.getHistoryState) {
        const hs = handler.getHistoryState();
        this.syncHistoryUI(hs.canUndo, hs.canRedo);
      } else {
        this.syncHistoryUI(false, false);
      }
      window.ORBIT_STUDIO.refreshIcons();
    },

    syncHistoryUI(canUndo, canRedo) {
      if ($('btn-undo')) $('btn-undo').disabled = !canUndo;
      if ($('btn-redo')) $('btn-redo').disabled = !canRedo;
    },

    async openUploadedFile(file) {
      const S = window.ORBIT_STUDIO;
      await S.runLockedTask(null, 'Detecting...', `Auto-detecting ${file.name}...`, async (tid) => {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/office/open', { method: 'POST', body: fd });
        if (!res.ok) {
          const msg = await res.text();
          throw new Error(msg || 'Failed to open file');
        }
        const data = await res.json();
        S.updateToast(tid, `Opened in ${data.category.toUpperCase()} Studio`, 'success', 2200);
        await this.routePayload(data);
      });
    },

    async routePayload(data) {
      const cat = data.category;
      if (cat === 'pdf') {
        await window.ORBIT_STUDIO.openNewPdfBytes(data.filename, data.pdf_base64, data.analysis);
        return;
      }
      if (cat === 'word' && window.OrbitWordStudio) {
        await window.OrbitWordStudio.open(data);
        return;
      }
      if (cat === 'sheet' && window.OrbitSheetStudio) {
        await window.OrbitSheetStudio.open(data);
        return;
      }
      if (cat === 'slides' && window.OrbitSlidesStudio) {
        await window.OrbitSlidesStudio.open(data);
        return;
      }
      if (cat === 'code') {
        await CodeStudio.open(data);
        return;
      }
      window.ORBIT_STUDIO.showToast(`Unsupported format: ${data.filename}`, 'error');
    },

    async openFromVault(rec) {
      const cat = rec.category;
      if (cat === 'word' && window.OrbitWordStudio) return window.OrbitWordStudio.openFromVault(rec);
      if (cat === 'sheet' && window.OrbitSheetStudio) return window.OrbitSheetStudio.openFromVault(rec);
      if (cat === 'slides' && window.OrbitSlidesStudio) return window.OrbitSlidesStudio.openFromVault(rec);
      if (cat === 'code') return CodeStudio.openFromVault(rec);
    },
  };

  // =====================================================================
  // ORBIT CODE / STRUCTURED TEXT STUDIO
  // =====================================================================
  const CodeStudio = {
    docId: null,
    filename: 'file.json',
    ext: '.json',
    text: '',
    wrap: false,

    async open(data) {
      this.docId = crypto.randomUUID ? crypto.randomUUID() : `code_${Date.now()}`;
      this.filename = data.filename || 'untitled.txt';
      this.ext = data.ext || '.txt';
      this.text = data.text || '';
      await this.persist();
      this.render();
    },

    async openFromVault(rec) {
      this.docId = rec.id;
      this.filename = rec.filename;
      this.ext = rec.ext || '.txt';
      this.text = rec.text || '';
      this.render();
    },

    async persist() {
      if (!this.docId) return;
      await window.ORBIT_STUDIO.Vault.saveDoc({
        id: this.docId,
        category: 'code',
        filename: this.filename,
        ext: this.ext,
        text: this.text,
        pageCount: Math.max(1, this.text.split('\n').length),
        fileSize: new Blob([this.text]).size,
        updatedAt: Date.now(),
      });
    },

    render() {
      const root = $('code-studio-view');
      root.innerHTML = `
        <div class="office-ribbon">
          <div class="ribbon-row">
            <div class="ribbon-group">
              <button class="rib-btn" id="code-fmt-json" title="Pretty Print JSON"><i data-lucide="braces"></i><span>Format JSON</span></button>
              <button class="rib-btn" id="code-min-json" title="Minify JSON"><i data-lucide="minimize-2"></i><span>Minify</span></button>
              <button class="rib-btn" id="code-wrap-btn" title="Toggle Word Wrap"><i data-lucide="wrap-text"></i><span>Wrap</span></button>
              <button class="rib-btn" id="code-copy-btn" title="Copy All"><i data-lucide="copy"></i><span>Copy</span></button>
              <button class="rib-btn lime" id="code-dl-btn" title="Download File"><i data-lucide="download"></i><span>Download</span></button>
            </div>
            <div class="ribbon-spacer"></div>
            <span id="code-stats" class="muted-text tabular-nums">0 lines &bull; 0 chars</span>
          </div>
        </div>
        <div class="code-workspace">
          <div id="code-gutter" class="code-gutter tabular-nums">1</div>
          <textarea id="code-editor" class="code-editor" spellcheck="false"></textarea>
        </div>
      `;

      StudioRouter.activateStudio('code', this.filename, {
        exportDoc: () => this.download(),
        getTextForAI: () => this.text,
        zoomBy: (delta) => {
          this.zoom = Math.min(200, Math.max(60, (this.zoom || 100) + delta));
          const fs = Math.round((13 * this.zoom) / 100);
          if ($('code-editor')) $('code-editor').style.fontSize = `${fs}px`;
          if ($('code-gutter')) $('code-gutter').style.fontSize = `${fs}px`;
        },
        resetZoom: () => {
          this.zoom = 100;
          if ($('code-editor')) $('code-editor').style.fontSize = '13px';
          if ($('code-gutter')) $('code-gutter').style.fontSize = '13px';
        },
      });

      const ed = $('code-editor');
      const gutter = $('code-gutter');
      ed.value = this.text;

      const syncMeta = () => {
        const lines = ed.value.split('\n').length;
        gutter.innerHTML = Array.from({ length: lines }, (_, i) => i + 1).join('<br>');
        $('code-stats').textContent = `${lines} lines • ${ed.value.length} chars`;
      };
      syncMeta();

      ed.oninput = () => {
        this.text = ed.value;
        syncMeta();
        this.persist();
      };
      ed.onscroll = () => { gutter.scrollTop = ed.scrollTop; };

      $('code-fmt-json').onclick = () => {
        try {
          ed.value = JSON.stringify(JSON.parse(ed.value), null, 2);
          this.text = ed.value;
          syncMeta();
          this.persist();
          window.ORBIT_STUDIO.showToast('JSON formatted cleanly', 'success');
        } catch (e) {
          window.ORBIT_STUDIO.showToast(`Invalid JSON: ${e.message}`, 'error');
        }
      };

      $('code-min-json').onclick = () => {
        try {
          ed.value = JSON.stringify(JSON.parse(ed.value));
          this.text = ed.value;
          syncMeta();
          this.persist();
          window.ORBIT_STUDIO.showToast('JSON minified', 'success');
        } catch (e) {
          window.ORBIT_STUDIO.showToast(`Invalid JSON: ${e.message}`, 'error');
        }
      };

      $('code-wrap-btn').onclick = () => {
        this.wrap = !this.wrap;
        ed.style.whiteSpace = this.wrap ? 'pre-wrap' : 'pre';
        $('code-wrap-btn').classList.toggle('active', this.wrap);
      };

      $('code-copy-btn').onclick = async () => {
        await navigator.clipboard.writeText(ed.value);
        window.ORBIT_STUDIO.showToast('Copied to clipboard', 'success');
      };

      $('code-dl-btn').onclick = () => this.download();
      window.ORBIT_STUDIO.refreshIcons();
    },

    download() {
      const blob = new Blob([this.text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = this.filename;
      a.click();
      URL.revokeObjectURL(url);
    },
  };

  // =====================================================================
  // INTERCEPT TOPBAR BUTTONS WHEN IN AN OFFICE STUDIO
  // =====================================================================
  function hookTopbarAndDashboard() {
    // Capture-phase listeners so Office studios handle Export / Undo / Redo / Rename cleanly
    $('btn-export').addEventListener('click', (e) => {
      if (StudioRouter.activeCategory && StudioRouter.activeHandler?.exportDoc) {
        e.stopImmediatePropagation();
        StudioRouter.activeHandler.exportDoc();
      }
    }, true);

    $('btn-undo').addEventListener('click', (e) => {
      if (StudioRouter.activeCategory && StudioRouter.activeHandler?.undo) {
        e.stopImmediatePropagation();
        StudioRouter.activeHandler.undo();
      }
    }, true);

    $('btn-redo').addEventListener('click', (e) => {
      if (StudioRouter.activeCategory && StudioRouter.activeHandler?.redo) {
        e.stopImmediatePropagation();
        StudioRouter.activeHandler.redo();
      }
    }, true);

    window.addEventListener('wheel', (e) => {
      if (!StudioRouter.activeCategory) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        StudioRouter.activeHandler?.zoomBy?.(e.deltaY < 0 ? 10 : -10);
      }
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      if (!StudioRouter.activeCategory) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === '=' || k === '+') {
        e.preventDefault();
        StudioRouter.activeHandler?.zoomBy?.(10);
        return;
      }
      if (k === '-' || k === '_') {
        e.preventDefault();
        StudioRouter.activeHandler?.zoomBy?.(-10);
        return;
      }
      if (k === '0') {
        e.preventDefault();
        StudioRouter.activeHandler?.resetZoom?.();
        return;
      }
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) StudioRouter.activeHandler?.redo?.();
        else StudioRouter.activeHandler?.undo?.();
      } else if (k === 'y') {
        e.preventDefault();
        StudioRouter.activeHandler?.redo?.();
      }
    });

    $('doc-title').addEventListener('click', async (e) => {
      if (StudioRouter.activeCategory && StudioRouter.activeHandler?.rename) {
        e.stopImmediatePropagation();
        const next = await window.ORBIT_STUDIO.showPrompt({
          title: 'Rename Document',
          subtitle: 'Update file name in local vault',
          defaultValue: $('doc-title').textContent,
          confirmText: 'Rename',
        });
        if (next && next.trim()) {
          StudioRouter.activeHandler.rename(next.trim());
          $('doc-title').textContent = next.trim();
        }
      }
    }, true);

    $('btn-ai').addEventListener('click', () => {
      if (StudioRouter.activeCategory && StudioRouter.activeHandler?.getTextForAI) {
        setTimeout(() => {
          const src = $('ai-source-input');
          const txt = StudioRouter.activeHandler.getTextForAI() || '';
          if (src) src.value = txt.slice(0, 12000);
          if ($('ai-scope-badge')) $('ai-scope-badge').textContent = `${StudioRouter.activeCategory.toUpperCase()} DOC`;
          if ($('ai-scope-meta')) {
            const wc = txt.trim() ? txt.trim().split(/\s+/).length : 0;
            $('ai-scope-meta').textContent = `${wc} words extracted`;
          }
          if ($('ai-empty-ocr-alert')) $('ai-empty-ocr-alert').classList.add('hidden');
        }, 20);
      }
    }, true);

    // Dashboard Quick-Create Buttons
    if ($('btn-new-word')) {
      $('btn-new-word').onclick = (e) => {
        e.stopPropagation();
        if (window.OrbitWordStudio) window.OrbitWordStudio.createBlank();
      };
    }
    if ($('btn-new-sheet')) {
      $('btn-new-sheet').onclick = (e) => {
        e.stopPropagation();
        if (window.OrbitSheetStudio) window.OrbitSheetStudio.createBlank();
      };
    }
    if ($('btn-new-slides')) {
      $('btn-new-slides').onclick = (e) => {
        e.stopPropagation();
        if (window.OrbitSlidesStudio) window.OrbitSlidesStudio.createBlank();
      };
    }
  }

  // =====================================================================
  // UNIVERSAL FONT MANAGER (System + Document Fonts + Google Fonts Auto-Loader)
  // =====================================================================
  const SYSTEM_FONTS = new Set([
    'arial', 'calibri', 'cambria', 'candara', 'comic sans ms', 'consolas',
    'constantia', 'corbel', 'courier new', 'courier', 'georgia', 'helvetica',
    'impact', 'lucida console', 'lucida sans unicode', 'palatino', 'palatino linotype',
    'segoe ui', 'segoe script', 'tahoma', 'times new roman', 'times', 'trebuchet ms',
    'verdana', 'sans-serif', 'serif', 'monospace', 'system-ui',
  ]);

  const CURATED_FONTS = [
    { group: 'Classic Office', fonts: ['Calibri', 'Arial', 'Times New Roman', 'Cambria', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Segoe UI', 'Garamond', 'Palatino'] },
    { group: 'Modern & Google', fonts: ['Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Nunito', 'Raleway', 'Ubuntu', 'Work Sans', 'DM Sans', 'Plus Jakarta Sans', 'Noto Sans', 'Space Grotesk'] },
    { group: 'Editorial & Display', fonts: ['Merriweather', 'Playfair Display', 'Oswald', 'Bebas Neue', 'Cinzel', 'Impact', 'Dancing Script'] },
    { group: 'Monospace & Code', fonts: ['JetBrains Mono', 'Fira Code', 'Consolas', 'Courier New'] },
  ];

  const LOADED_GOOGLE_FONTS = new Set(['Inter', 'JetBrains Mono', 'Merriweather', 'Playfair Display', 'Poppins', 'Space Grotesk', 'Dancing Script']);

  const OrbitFontManager = {
    clean(name) {
      if (!name) return '';
      let s = String(name).split(',')[0].trim().replace(/^['"]|['"]$/g, '');
      if (s.includes('+') && s.split('+')[0].length === 6) s = s.split('+')[1];
      return s;
    },

    ensureFontsLoaded(fontList = []) {
      for (const raw of fontList) {
        const fn = this.clean(raw);
        if (!fn || fn.startsWith('+')) continue;
        if (SYSTEM_FONTS.has(fn.toLowerCase()) || LOADED_GOOGLE_FONTS.has(fn)) continue;
        LOADED_GOOGLE_FONTS.add(fn);
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fn).replace(/%20/g, '+')}:ital,wght@0,400;0,600;0,700;1,400&display=swap`;
        document.head.appendChild(link);
      }
    },

    populateFontSelect(selectEl, docFonts = []) {
      if (!selectEl) return;
      const cleanedDoc = [...new Set((docFonts || []).map((f) => this.clean(f)).filter((f) => f && !f.startsWith('+')))];
      this.ensureFontsLoaded(cleanedDoc);

      const knownLower = new Set(CURATED_FONTS.flatMap((g) => g.fonts.map((f) => f.toLowerCase())));
      const customDoc = cleanedDoc.filter((f) => !knownLower.has(f.toLowerCase()));

      let html = '';
      if (customDoc.length) {
        html += `<optgroup label="In This Document">${customDoc.map((f) => `<option value="${f}">${f}</option>`).join('')}</optgroup>`;
      }
      for (const grp of CURATED_FONTS) {
        html += `<optgroup label="${grp.group}">${grp.fonts.map((f) => `<option value="${f}">${f}</option>`).join('')}</optgroup>`;
      }
      selectEl.innerHTML = html;
    },
  };

  window.OrbitFontManager = OrbitFontManager;
  window.OrbitOfficeRouter = StudioRouter;
  hookTopbarAndDashboard();
})();
