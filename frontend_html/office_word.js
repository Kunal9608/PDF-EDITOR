(() => {
  const $ = (id) => document.getElementById(id);

  const WordStudio = {
    docId: null,
    filename: 'Untitled Document.docx',
    html: '<p><br></p>',
    pageSize: 'A4',
    orientation: 'portrait',
    margins: 'normal',
    columns: 1,
    paperMode: 'light', // 'light' | 'dark'
    zoom: 100,
    activeTab: 'home',
    undoStack: [],
    redoStack: [],
    _saveTimer: null,

    async createBlank() {
      const sampleHtml = `
        <h1>Untitled Document</h1>
        <p style="color:#64748B;">Start typing here, or use the Microsoft-grade ribbon above to format text, insert tables, images, callouts, and export to <strong>.docx</strong> or <strong>.pdf</strong>.</p>
        <p><br></p>
      `;
      await this.open({
        filename: 'Untitled Document.docx',
        html: sampleHtml,
      });
    },

    async open(data) {
      this.docId = crypto.randomUUID ? crypto.randomUUID() : `word_${Date.now()}`;
      this.filename = data.filename || 'Document.docx';
      this.html = data.html || '<p><br></p>';
      this.fontsUsed = data.fontsUsed || [];
      this.pageSize = 'A4';
      this.orientation = 'portrait';
      this.margins = 'normal';
      this.columns = 1;
      this.paperMode = 'light';
      this.zoom = 100;
      this.undoStack = [this.html];
      this.redoStack = [];
      await this.persist();
      this.render();
    },

    async openFromVault(rec) {
      this.docId = rec.id;
      this.filename = rec.filename || 'Document.docx';
      this.html = rec.html || '<p><br></p>';
      this.pageSize = rec.pageSize || 'A4';
      this.orientation = rec.orientation || 'portrait';
      this.margins = rec.margins || 'normal';
      this.columns = rec.columns || 1;
      this.paperMode = rec.paperMode || 'light';
      this.zoom = 100;
      this.undoStack = [this.html];
      this.redoStack = [];
      this.render();
    },

    async persist() {
      if (!this.docId) return;
      const plain = this.getPlainText();
      const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
      await window.ORBIT_STUDIO.Vault.saveDoc({
        id: this.docId,
        category: 'word',
        filename: this.filename,
        html: this.html,
        pageSize: this.pageSize,
        orientation: this.orientation,
        margins: this.margins,
        columns: this.columns,
        paperMode: this.paperMode,
        wordCount: words,
        pageCount: Math.max(1, Math.ceil(words / 350)),
        fileSize: new Blob([this.html]).size,
        updatedAt: Date.now(),
      });
    },

    schedulePersist() {
      window.ORBIT_STUDIO.setSaveStatus('SAVING...', 'dirty');
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(async () => {
        await this.persist();
        window.ORBIT_STUDIO.setSaveStatus('LOCAL SYNC', 'saved');
      }, 450);
    },

    getPlainText() {
      const ed = $('word-page-editor');
      return ed ? ed.innerText || '' : this.html.replace(/<[^>]+>/g, ' ');
    },

    pushHistory() {
      const ed = $('word-page-editor');
      if (!ed) return;
      const cur = ed.innerHTML;
      if (this.undoStack[this.undoStack.length - 1] !== cur) {
        this.undoStack.push(cur);
        if (this.undoStack.length > 60) this.undoStack.shift();
        this.redoStack = [];
        window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, false);
      }
    },

    undo() {
      if (this.undoStack.length <= 1) return;
      const cur = this.undoStack.pop();
      this.redoStack.push(cur);
      const prev = this.undoStack[this.undoStack.length - 1];
      this.html = prev;
      if ($('word-page-editor')) $('word-page-editor').innerHTML = prev;
      this.updateOutlineAndStats();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    redo() {
      if (!this.redoStack.length) return;
      const next = this.redoStack.pop();
      this.undoStack.push(next);
      this.html = next;
      if ($('word-page-editor')) $('word-page-editor').innerHTML = next;
      this.updateOutlineAndStats();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    exec(cmd, val = null) {
      const ed = $('word-page-editor');
      if (!ed) return;
      ed.focus();
      document.execCommand(cmd, false, val);
      this.html = ed.innerHTML;
      this.pushHistory();
      this.updateOutlineAndStats();
      this.schedulePersist();
    },

    render() {
      const root = $('word-studio-view');
      root.innerHTML = `
        <div class="office-ribbon">
          <div class="ribbon-tabs">
            <button class="rib-tab active" data-wtab="home">Home</button>
            <button class="rib-tab" data-wtab="insert">Insert</button>
            <button class="rib-tab" data-wtab="layout">Layout</button>
            <button class="rib-tab" data-wtab="review">Review &amp; AI</button>
            <button class="rib-tab" data-wtab="view">View</button>
            <div class="ribbon-spacer"></div>
            <div class="rib-export-pills">
              <button class="rib-btn lime" id="word-exp-docx"><i data-lucide="download"></i><span>.DOCX</span></button>
              <button class="rib-btn cobalt" id="word-exp-pdf"><i data-lucide="file-text"></i><span>.PDF</span></button>
              <button class="rib-btn" id="word-exp-md"><span>.MD</span></button>
              <button class="rib-btn" id="word-exp-html"><span>.HTML</span></button>
            </div>
          </div>

          <!-- HOME TAB -->
          <div class="ribbon-row" id="wtab-home">
            <div class="ribbon-group">
              <select id="w-font-family" class="rib-select" title="Font Family">
                <option value="Calibri, sans-serif">Calibri</option>
                <option value="Arial, sans-serif">Arial</option>
                <option value="Inter, sans-serif">Inter</option>
                <option value="'Times New Roman', serif">Times New Roman</option>
                <option value="Georgia, serif">Georgia</option>
                <option value="Merriweather, serif">Merriweather</option>
                <option value="'Playfair Display', serif">Playfair Display</option>
                <option value="Poppins, sans-serif">Poppins</option>
                <option value="'Space Grotesk', sans-serif">Space Grotesk</option>
                <option value="'JetBrains Mono', monospace">JetBrains Mono</option>
                <option value="'Courier New', monospace">Courier New</option>
              </select>
              <select id="w-font-size" class="rib-select sm" title="Font Size">
                <option value="2">10pt</option>
                <option value="3" selected>12pt</option>
                <option value="4">14pt</option>
                <option value="5">18pt</option>
                <option value="6">24pt</option>
                <option value="7">36pt</option>
              </select>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-icon" data-wcmd="bold" title="Bold (Ctrl+B)"><i data-lucide="bold"></i></button>
              <button class="rib-icon" data-wcmd="italic" title="Italic (Ctrl+I)"><i data-lucide="italic"></i></button>
              <button class="rib-icon" data-wcmd="underline" title="Underline (Ctrl+U)"><i data-lucide="underline"></i></button>
              <button class="rib-icon" data-wcmd="strikeThrough" title="Strikethrough"><i data-lucide="strikethrough"></i></button>
              <button class="rib-icon" data-wcmd="subscript" title="Subscript">X₂</button>
              <button class="rib-icon" data-wcmd="superscript" title="Superscript">X²</button>
              <label class="rib-color" title="Text Color"><span>A</span><input type="color" id="w-forecolor" value="#0F172A" /></label>
              <label class="rib-color" title="Highlight Color"><i data-lucide="highlighter"></i><input type="color" id="w-hilitecolor" value="#FEF08A" /></label>
              <button class="rib-icon" data-wcmd="removeFormat" title="Clear Formatting"><i data-lucide="eraser"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <select id="w-block-style" class="rib-select" title="Paragraph Style">
                <option value="P">Normal</option>
                <option value="H1">Heading 1</option>
                <option value="H2">Heading 2</option>
                <option value="H3">Heading 3</option>
                <option value="H4">Heading 4</option>
                <option value="BLOCKQUOTE">Quote</option>
                <option value="PRE">Code Block</option>
              </select>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-icon" data-wcmd="justifyLeft" title="Align Left"><i data-lucide="align-left"></i></button>
              <button class="rib-icon" data-wcmd="justifyCenter" title="Center"><i data-lucide="align-center"></i></button>
              <button class="rib-icon" data-wcmd="justifyRight" title="Align Right"><i data-lucide="align-right"></i></button>
              <button class="rib-icon" data-wcmd="justifyFull" title="Justify"><i data-lucide="align-justify"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-icon" data-wcmd="insertUnorderedList" title="Bullets"><i data-lucide="list"></i></button>
              <button class="rib-icon" data-wcmd="insertOrderedList" title="Numbering"><i data-lucide="list-ordered"></i></button>
              <button class="rib-icon" data-wcmd="outdent" title="Decrease Indent"><i data-lucide="outdent"></i></button>
              <button class="rib-icon" data-wcmd="indent" title="Increase Indent"><i data-lucide="indent"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-btn" id="w-btn-find" title="Find &amp; Replace"><i data-lucide="search"></i><span>Find/Replace</span></button>
            </div>
          </div>

          <!-- INSERT TAB -->
          <div class="ribbon-row hidden" id="wtab-insert">
            <div class="ribbon-group">
              <button class="rib-btn" id="w-ins-table"><i data-lucide="table"></i><span>Insert Table</span></button>
              <button class="rib-btn" id="w-ins-image"><i data-lucide="image-plus"></i><span>Insert Image</span></button>
              <input type="file" id="w-img-file" accept="image/*" class="hidden" />
              <button class="rib-btn" id="w-ins-link"><i data-lucide="link"></i><span>Hyperlink</span></button>
              <button class="rib-btn" id="w-ins-hr"><i data-lucide="minus"></i><span>Divider</span></button>
              <button class="rib-btn" id="w-ins-pagebreak"><i data-lucide="separator-horizontal"></i><span>Page Break</span></button>
              <button class="rib-btn" id="w-ins-callout"><i data-lucide="message-square-quote"></i><span>Callout Box</span></button>
              <button class="rib-btn" id="w-ins-date"><i data-lucide="calendar"></i><span>Date &amp; Time</span></button>
            </div>
          </div>

          <!-- LAYOUT TAB -->
          <div class="ribbon-row hidden" id="wtab-layout">
            <div class="ribbon-group">
              <label class="rib-lbl">Page Size</label>
              <select id="w-page-size" class="rib-select">
                <option value="A4">A4 (210 × 297 mm)</option>
                <option value="Letter">Letter (8.5 × 11 in)</option>
                <option value="Legal">Legal (8.5 × 14 in)</option>
              </select>
              <label class="rib-lbl">Orientation</label>
              <select id="w-orientation" class="rib-select">
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
              <label class="rib-lbl">Margins</label>
              <select id="w-margins" class="rib-select">
                <option value="normal">Normal (1 in)</option>
                <option value="narrow">Narrow (0.5 in)</option>
                <option value="wide">Wide (1.5 in)</option>
              </select>
              <label class="rib-lbl">Columns</label>
              <select id="w-columns" class="rib-select sm">
                <option value="1">1 Col</option>
                <option value="2">2 Cols</option>
              </select>
            </div>
          </div>

          <!-- REVIEW & AI TAB -->
          <div class="ribbon-row hidden" id="wtab-review">
            <div class="ribbon-group">
              <button class="rib-btn cobalt" id="w-ai-grammar"><i data-lucide="spell-check"></i><span>AI Fix Grammar</span></button>
              <button class="rib-btn cobalt" id="w-ai-rewrite"><i data-lucide="sparkles"></i><span>AI Polish &amp; Rewrite</span></button>
              <button class="rib-btn cobalt" id="w-ai-summarize"><i data-lucide="list-checks"></i><span>AI Summarize</span></button>
              <button class="rib-btn" id="w-ai-translate"><i data-lucide="languages"></i><span>Translate to Hindi</span></button>
            </div>
          </div>

          <!-- VIEW TAB -->
          <div class="ribbon-row hidden" id="wtab-view">
            <div class="ribbon-group">
              <button class="rib-btn" id="w-toggle-paper"><i data-lucide="sun-moon"></i><span>Toggle Paper Theme</span></button>
              <label class="rib-lbl">Zoom</label>
              <select id="w-zoom" class="rib-select sm">
                <option value="75">75%</option>
                <option value="90">90%</option>
                <option value="100" selected>100%</option>
                <option value="125">125%</option>
                <option value="150">150%</option>
              </select>
            </div>
          </div>

          <!-- FIND & REPLACE BAR -->
          <div id="w-find-bar" class="find-replace-bar hidden">
            <input id="w-find-input" type="text" class="input-clean sm" placeholder="Find text..." />
            <input id="w-replace-input" type="text" class="input-clean sm" placeholder="Replace with..." />
            <button id="w-do-replace-all" class="btn-lime sm">Replace All</button>
            <button id="w-close-find" class="icon-btn-xs"><i data-lucide="x"></i></button>
          </div>
        </div>

        <div class="word-body">
          <aside class="word-outline-pane">
            <div class="panel-subheader"><span>NAVIGATION OUTLINE</span></div>
            <div id="word-outline-list" class="word-outline-list"></div>
          </aside>

          <main class="word-canvas-scroll">
            <div id="word-page-sheet" class="word-page-sheet">
              <div id="word-page-editor" class="word-page-editor" contenteditable="true" spellcheck="true"></div>
            </div>
          </main>
        </div>

        <footer class="office-statusbar">
          <div class="status-left">
            <span class="tool-hud-pill">WORD STUDIO</span>
            <span id="w-stat-words" class="tabular-nums">0 words</span>
            <span class="divider-v"></span>
            <span id="w-stat-chars" class="tabular-nums muted-text">0 chars</span>
            <span class="divider-v"></span>
            <span id="w-stat-read" class="tabular-nums muted-text">1 min read</span>
          </div>
          <div class="status-right">
            <span id="w-stat-layout" class="muted-text">A4 • Portrait</span>
            <span class="divider-v"></span>
            <button id="w-zoom-out" class="icon-btn-sm" title="Zoom Out"><i data-lucide="zoom-out"></i></button>
            <span id="w-zoom-val" class="tabular-nums" style="min-width:40px;text-align:center;">100%</span>
            <button id="w-zoom-in" class="icon-btn-sm" title="Zoom In"><i data-lucide="zoom-in"></i></button>
            <button id="w-zoom-reset" class="btn-ghost sm">Reset</button>
          </div>
        </footer>
      `;

      window.OrbitOfficeRouter.activateStudio('word', this.filename, {
        undo: () => this.undo(),
        redo: () => this.redo(),
        getHistoryState: () => ({ canUndo: this.undoStack.length > 1, canRedo: this.redoStack.length > 0 }),
        rename: (newName) => { this.filename = newName; this.schedulePersist(); },
        exportDoc: () => this.exportAs('docx'),
        getTextForAI: () => this.getPlainText(),
        zoomBy: (d) => this.setZoom(this.zoom + d),
        resetZoom: () => this.setZoom(100),
      });

      const ed = $('word-page-editor');
      ed.innerHTML = this.html;
      if (window.OrbitFontManager) {
        window.OrbitFontManager.ensureFontsLoaded(this.fontsUsed || []);
        window.OrbitFontManager.populateFontSelect($('w-font-family'), this.fontsUsed || []);
      }
      this.applyPageLayoutStyles();
      this.updateOutlineAndStats();
      this.bindEvents();
      window.ORBIT_STUDIO.refreshIcons();
    },

    setZoom(val) {
      this.zoom = Math.min(250, Math.max(50, Math.round(val)));
      this.applyPageLayoutStyles();
      if ($('w-zoom')) $('w-zoom').value = String(this.zoom);
      if ($('w-zoom-val')) $('w-zoom-val').textContent = `${this.zoom}%`;
    },

    applyPageLayoutStyles() {
      const sheet = $('word-page-sheet');
      const ed = $('word-page-editor');
      if (!sheet || !ed) return;
      const isMobile = window.innerWidth <= 768;
      if (isMobile) {
        sheet.style.width = '100%';
        sheet.style.minHeight = '70vh';
        sheet.style.transform = 'none';
        sheet.style.zoom = this.zoom !== 100 ? String(this.zoom / 100) : '1';
        sheet.classList.toggle('dark-paper', this.paperMode === 'dark');
        ed.style.padding = '18px 16px';
        ed.style.columnCount = '1';
        if ($('w-stat-layout')) $('w-stat-layout').textContent = 'Mobile Fit';
        return;
      }
      const dims = {
        A4: [794, 1123],
        Letter: [816, 1056],
        Legal: [816, 1344],
      }[this.pageSize] || [794, 1123];
      const w = this.orientation === 'landscape' ? dims[1] : dims[0];
      const h = this.orientation === 'landscape' ? dims[0] : dims[1];
      sheet.style.width = `${w}px`;
      sheet.style.minHeight = `${h}px`;
      sheet.style.zoom = '1';
      sheet.style.transform = `scale(${this.zoom / 100})`;
      sheet.style.transformOrigin = 'top center';
      sheet.classList.toggle('dark-paper', this.paperMode === 'dark');

      const pad = this.margins === 'narrow' ? '36px 42px' : this.margins === 'wide' ? '72px 96px' : '64px 76px';
      ed.style.padding = pad;
      ed.style.columnCount = String(this.columns);
      ed.style.columnGap = '32px';

      if ($('w-stat-layout')) {
        $('w-stat-layout').textContent = `${this.pageSize} • ${this.orientation === 'landscape' ? 'Landscape' : 'Portrait'}`;
      }
    },

    updateOutlineAndStats() {
      const ed = $('word-page-editor');
      const list = $('word-outline-list');
      if (!ed) return;
      const text = ed.innerText || '';
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      const chars = text.length;
      if ($('w-stat-words')) $('w-stat-words').textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
      if ($('w-stat-chars')) $('w-stat-chars').textContent = `${chars} chars`;
      if ($('w-stat-read')) $('w-stat-read').textContent = `${Math.max(1, Math.ceil(words / 200))} min read`;

      if (list) {
        const headings = Array.from(ed.querySelectorAll('h1, h2, h3, h4'));
        if (!headings.length) {
          list.innerHTML = `<div class="muted-text" style="padding:12px;">Add Headings (H1–H4) to see document outline.</div>`;
        } else {
          list.innerHTML = headings
            .map((h, i) => {
              const lvl = h.tagName.toLowerCase();
              const label = (h.textContent || '').trim() || `Untitled ${lvl.toUpperCase()}`;
              return `<button class="outline-item ${lvl}" data-hidx="${i}">${label}</button>`;
            })
            .join('');
          list.querySelectorAll('.outline-item').forEach((btn) => {
            btn.onclick = () => {
              const target = headings[Number(btn.dataset.hidx)];
              if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            };
          });
        }
      }
    },

    async exportAs(fmt) {
      const S = window.ORBIT_STUDIO;
      await S.runLockedTask(null, 'Exporting...', `Generating ${fmt.toUpperCase()} file...`, async (tid) => {
        const res = await fetch('/api/office/word/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: this.filename,
            html: this.html,
            format: fmt,
            pageSize: this.pageSize,
            orientation: this.orientation,
          }),
        });
        if (!res.ok) throw new Error(await res.text());
        const blob = await res.blob();
        const base = this.filename.replace(/\.[^.]+$/, '');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${base}.${fmt}`;
        a.click();
        URL.revokeObjectURL(url);
        S.updateToast(tid, `Exported ${base}.${fmt}`, 'success', 2400);
      });
    },

    async runAIAction(task, targetLang = 'Hindi') {
      const S = window.ORBIT_STUDIO;
      const sel = window.getSelection();
      const selectedText = sel && sel.toString().trim() ? sel.toString() : '';
      const sourceText = selectedText || this.getPlainText();
      if (!sourceText.trim()) return S.showToast('Document is empty', 'error');

      await S.runLockedTask(null, 'ORBIT AI...', 'Processing with ORBIT AI...', async (tid) => {
        const res = await fetch('/api/ai/assist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task, text: sourceText.slice(0, 8000), target_lang: targetLang }),
        });
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json();
        const output =
          data.corrected_text ||
          data.translated_text ||
          data.summary ||
          data.answer ||
          data.enhanced_text ||
          (Array.isArray(data.variants) && data.variants[0]?.text) ||
          data.result ||
          data.output ||
          JSON.stringify(data);
        if (selectedText && task !== 'summarize') {
          this.exec('insertText', output);
          S.updateToast(tid, 'Replaced selection with AI output!', 'success');
        } else {
          const ed = $('word-page-editor');
          if (ed) {
            const box = document.createElement('blockquote');
            box.style.borderLeft = '3px solid #1558C9';
            box.style.paddingLeft = '12px';
            box.style.color = '#1E293B';
            box.innerHTML = `<strong>ORBIT AI (${task}):</strong><br>${output.replace(/\n/g, '<br>')}`;
            ed.appendChild(box);
            this.html = ed.innerHTML;
            this.pushHistory();
            this.schedulePersist();
          }
          S.updateToast(tid, 'AI result inserted!', 'success');
        }
      });
    },

    bindEvents() {
      const ed = $('word-page-editor');
      ed.oninput = () => {
        this.html = ed.innerHTML;
        this.pushHistory();
        this.updateOutlineAndStats();
        this.schedulePersist();
      };

      // Ribbon tabs
      document.querySelectorAll('#word-studio-view .rib-tab').forEach((tab) => {
        tab.onclick = () => {
          document.querySelectorAll('#word-studio-view .rib-tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          ['home', 'insert', 'layout', 'review', 'view'].forEach((k) => {
            const pane = $(`wtab-${k}`);
            if (pane) pane.classList.toggle('hidden', k !== tab.dataset.wtab);
          });
        };
      });

      // Format buttons
      document.querySelectorAll('#word-studio-view [data-wcmd]').forEach((btn) => {
        btn.onclick = () => this.exec(btn.dataset.wcmd);
      });

      $('w-font-family').onchange = (e) => this.exec('fontName', e.target.value);
      $('w-font-size').onchange = (e) => this.exec('fontSize', e.target.value);
      $('w-forecolor').oninput = (e) => this.exec('foreColor', e.target.value);
      $('w-hilitecolor').oninput = (e) => this.exec('hiliteColor', e.target.value);
      $('w-block-style').onchange = (e) => this.exec('formatBlock', e.target.value);

      // Find & Replace
      $('w-btn-find').onclick = () => $('w-find-bar').classList.toggle('hidden');
      $('w-close-find').onclick = () => $('w-find-bar').classList.add('hidden');
      $('w-do-replace-all').onclick = () => {
        const findVal = $('w-find-input').value;
        const repVal = $('w-replace-input').value;
        if (!findVal) return;
        const re = new RegExp(findVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
        ed.innerHTML = ed.innerHTML.replace(re, repVal);
        this.html = ed.innerHTML;
        this.pushHistory();
        this.schedulePersist();
        window.ORBIT_STUDIO.showToast('Replaced all occurrences', 'success');
      };

      // Insert Tab
      $('w-ins-table').onclick = async () => {
        const spec = await window.ORBIT_STUDIO.showPrompt({
          title: 'Insert Table',
          subtitle: 'Specify Rows x Columns (e.g. 4x4)',
          defaultValue: '4x4',
          confirmText: 'Insert',
        });
        if (!spec) return;
        const [rStr, cStr] = spec.toLowerCase().split('x');
        const rows = Math.max(1, Math.min(20, parseInt(rStr, 10) || 3));
        const cols = Math.max(1, Math.min(12, parseInt(cStr, 10) || 3));
        let tbl = '<table style="border-collapse:collapse;width:100%;margin:12px 0;">';
        for (let r = 0; r < rows; r++) {
          tbl += '<tr>';
          for (let c = 0; c < cols; c++) {
            const tag = r === 0 ? 'th' : 'td';
            const bg = r === 0 ? 'background:#F1F5F9;font-weight:600;' : '';
            tbl += `<${tag} style="border:1px solid #CBD5E1;padding:8px 10px;${bg}">${r === 0 ? `Header ${c + 1}` : '&nbsp;'}</${tag}>`;
          }
          tbl += '</tr>';
        }
        tbl += '</table><p><br></p>';
        this.exec('insertHTML', tbl);
      };

      $('w-ins-image').onclick = () => $('w-img-file').click();
      $('w-img-file').onchange = (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          this.exec('insertHTML', `<img src="${reader.result}" style="max-width:100%;height:auto;border-radius:6px;margin:8px 0;" />`);
        };
        reader.readAsDataURL(f);
        e.target.value = '';
      };

      $('w-ins-link').onclick = async () => {
        const url = await window.ORBIT_STUDIO.showPrompt({ title: 'Insert Hyperlink', defaultValue: 'https://', confirmText: 'Insert' });
        if (url) this.exec('createLink', url);
      };
      $('w-ins-hr').onclick = () => this.exec('insertHorizontalRule');
      $('w-ins-pagebreak').onclick = () => this.exec('insertHTML', '<div style="page-break-after:always;border-top:2px dashed #CBD5E1;margin:18px 0;text-align:center;color:#94A3B8;font-size:10px;">PAGE BREAK</div><p><br></p>');
      $('w-ins-callout').onclick = () => this.exec('insertHTML', '<blockquote style="border-left:4px solid #1558C9;background:#EFF6FF;padding:12px 16px;border-radius:4px;margin:12px 0;color:#1E3A8A;"><strong>Note:</strong> Write your key callout here.</blockquote><p><br></p>');
      $('w-ins-date').onclick = () => this.exec('insertText', new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }));

      // Layout Tab
      $('w-page-size').value = this.pageSize;
      $('w-orientation').value = this.orientation;
      $('w-margins').value = this.margins;
      $('w-columns').value = String(this.columns);
      $('w-page-size').onchange = (e) => { this.pageSize = e.target.value; this.applyPageLayoutStyles(); this.schedulePersist(); };
      $('w-orientation').onchange = (e) => { this.orientation = e.target.value; this.applyPageLayoutStyles(); this.schedulePersist(); };
      $('w-margins').onchange = (e) => { this.margins = e.target.value; this.applyPageLayoutStyles(); this.schedulePersist(); };
      $('w-columns').onchange = (e) => { this.columns = Number(e.target.value); this.applyPageLayoutStyles(); this.schedulePersist(); };

      // Review & AI Tab
      $('w-ai-grammar').onclick = () => this.runAIAction('grammar');
      $('w-ai-rewrite').onclick = () => this.runAIAction('rewrite');
      $('w-ai-summarize').onclick = () => this.runAIAction('summarize');
      $('w-ai-translate').onclick = () => this.runAIAction('translate', 'Hindi');

      // View Tab
      $('w-toggle-paper').onclick = () => {
        this.paperMode = this.paperMode === 'light' ? 'dark' : 'light';
        this.applyPageLayoutStyles();
        this.schedulePersist();
      };
      $('w-zoom').onchange = (e) => this.setZoom(Number(e.target.value));
      if ($('w-zoom-out')) $('w-zoom-out').onclick = () => this.setZoom(this.zoom - 10);
      if ($('w-zoom-in')) $('w-zoom-in').onclick = () => this.setZoom(this.zoom + 10);
      if ($('w-zoom-reset')) $('w-zoom-reset').onclick = () => this.setZoom(100);
      window.addEventListener('resize', () => {
        if (window.OrbitOfficeRouter?.activeCategory === 'word') this.applyPageLayoutStyles();
      });

      // Exports
      $('word-exp-docx').onclick = () => this.exportAs('docx');
      $('word-exp-pdf').onclick = () => this.exportAs('pdf');
      $('word-exp-md').onclick = () => this.exportAs('md');
      $('word-exp-html').onclick = () => this.exportAs('html');
    },
  };

  window.OrbitWordStudio = WordStudio;
})();
