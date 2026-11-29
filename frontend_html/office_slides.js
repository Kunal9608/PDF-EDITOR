(() => {
  const $ = (id) => document.getElementById(id);

  const SLIDE_THEMES = {
    obsidian: { bg: '#0C1018', text: '#F3F6FC', accent: '#D4FF24' },
    cobalt: { bg: '#0B1E40', text: '#FFFFFF', accent: '#60A5FA' },
    minimal: { bg: '#FFFFFF', text: '#0F172A', accent: '#1558C9' },
    emerald: { bg: '#062019', text: '#ECFDF5', accent: '#34D399' },
  };

  const SlidesStudio = {
    docId: null,
    filename: 'Presentation.pptx',
    width: 960,
    height: 540,
    slides: [],
    fontsUsed: [],
    activeIdx: 0,
    selectedElId: null,
    stageScale: 1,
    zoom: 100,
    showNotes: true,
    undoStack: [],
    redoStack: [],
    _saveTimer: null,

    async createBlank() {
      await this.open({
        filename: 'Untitled Presentation.pptx',
        width: 960,
        height: 540,
        slides: [
          {
            id: 'slide_1',
            bg: '#0C1018',
            transition: 'fade',
            notes: 'Welcome slide — introduce the topic.',
            elements: [
              {
                id: 'el_1', type: 'text', x: 80, y: 150, w: 800, h: 110,
                text: 'ORBIT Presentation Studio', fontSize: 44, fontFamily: 'Space Grotesk',
                color: '#F3F6FC', bold: true, align: 'center', vAlign: 'middle', fill: 'transparent', stroke: 'transparent',
              },
              {
                id: 'el_2', type: 'text', x: 160, y: 270, w: 640, h: 60,
                text: 'Double-click any text to edit • Drag to move • Export to .PPTX or .PDF',
                fontSize: 18, fontFamily: 'Inter', color: '#9AA5BC', align: 'center', vAlign: 'middle',
                fill: 'transparent', stroke: 'transparent',
              },
              {
                id: 'el_3', type: 'roundRect', x: 380, y: 360, w: 200, h: 48,
                text: 'GET STARTED', fontSize: 14, fontFamily: 'Inter', color: '#030407',
                bold: true, align: 'center', vAlign: 'middle', fill: '#D4FF24', stroke: 'transparent',
              },
            ],
          },
        ],
      });
    },

    async open(data) {
      this.docId = crypto.randomUUID ? crypto.randomUUID() : `slides_${Date.now()}`;
      this.filename = data.filename || 'Presentation.pptx';
      this.width = data.width || 960;
      this.height = data.height || 540;
      this.slides = data.slides || [];
      this.fontsUsed = data.fontsUsed || [];
      this.activeIdx = 0;
      this.selectedElId = null;
      this.undoStack = [JSON.stringify(this.slides)];
      this.redoStack = [];
      await this.persist();
      this.render();
    },

    async openFromVault(rec) {
      this.docId = rec.id;
      this.filename = rec.filename || 'Presentation.pptx';
      this.width = rec.width || 960;
      this.height = rec.height || 540;
      this.slides = rec.slides || [];
      this.fontsUsed = rec.fontsUsed || [];
      this.activeIdx = 0;
      this.selectedElId = null;
      this.undoStack = [JSON.stringify(this.slides)];
      this.redoStack = [];
      this.render();
    },

    activeSlide() {
      return this.slides[this.activeIdx] || this.slides[0];
    },

    selectedEl() {
      const sl = this.activeSlide();
      return sl?.elements.find((e) => e.id === this.selectedElId) || null;
    },

    pushHistory() {
      const snap = JSON.stringify(this.slides);
      if (this.undoStack[this.undoStack.length - 1] !== snap) {
        this.undoStack.push(snap);
        if (this.undoStack.length > 50) this.undoStack.shift();
        this.redoStack = [];
        window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, false);
      }
    },

    undo() {
      if (this.undoStack.length <= 1) return;
      this.redoStack.push(this.undoStack.pop());
      this.slides = JSON.parse(this.undoStack[this.undoStack.length - 1]);
      this.activeIdx = Math.min(this.activeIdx, this.slides.length - 1);
      this.renderAllPanes();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    redo() {
      if (!this.redoStack.length) return;
      const next = this.redoStack.pop();
      this.undoStack.push(next);
      this.slides = JSON.parse(next);
      this.activeIdx = Math.min(this.activeIdx, this.slides.length - 1);
      this.renderAllPanes();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    async persist() {
      if (!this.docId) return;
      await window.ORBIT_STUDIO.Vault.saveDoc({
        id: this.docId,
        category: 'slides',
        filename: this.filename,
        width: this.width,
        height: this.height,
        slides: this.slides,
        fontsUsed: this.fontsUsed,
        slideCount: this.slides.length,
        pageCount: this.slides.length,
        fileSize: new Blob([JSON.stringify(this.slides)]).size,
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

    render() {
      const root = $('slides-studio-view');
      root.innerHTML = `
        <div class="office-ribbon">
          <div class="ribbon-tabs">
            <button class="rib-tab active" data-ptab="home">Home</button>
            <button class="rib-tab" data-ptab="insert">Insert</button>
            <button class="rib-tab" data-ptab="design">Design</button>
            <button class="rib-tab" data-ptab="transitions">Transitions</button>
            <button class="rib-tab" data-ptab="animations">Animations</button>
            <button class="rib-tab" data-ptab="review">Review &amp; AI</button>
            <button class="rib-tab" data-ptab="view">View</button>
            <div class="ribbon-spacer"></div>
            <div class="rib-export-pills">
              <button class="rib-btn cobalt" id="p-present"><i data-lucide="play"></i><span>Present (F5)</span></button>
              <button class="rib-btn lime" id="p-exp-pptx"><i data-lucide="download"></i><span>.PPTX</span></button>
              <button class="rib-btn" id="p-exp-pdf"><span>.PDF</span></button>
            </div>
          </div>

          <!-- HOME -->
          <div class="ribbon-row" id="ptab-home">
            <div class="ribbon-group">
              <button class="rib-btn lime" id="p-new-slide"><i data-lucide="plus-square"></i><span>New Slide</span></button>
              <select id="p-layout-picker" class="rib-select sm" title="New Slide Layout">
                <option value="content">Title &amp; Content</option>
                <option value="title">Title Slide</option>
                <option value="two">Two Columns</option>
                <option value="blank">Blank Slide</option>
              </select>
              <button class="rib-btn" id="p-dup-slide" title="Duplicate Slide"><i data-lucide="copy"></i></button>
              <button class="rib-btn" id="p-del-slide" title="Delete Slide"><i data-lucide="trash-2"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-btn cobalt" id="p-q-add-text" title="Add Text Box"><i data-lucide="type"></i><span>+ Text</span></button>
              <button class="rib-btn cobalt" id="p-q-add-img" title="Add Image"><i data-lucide="image-plus"></i><span>+ Image</span></button>
              <button class="rib-btn" id="p-q-add-rect" title="Add Shape"><i data-lucide="square"></i><span>+ Shape</span></button>
              <button class="rib-btn" id="p-q-add-table" title="Add Table"><i data-lucide="table"></i><span>+ Table</span></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <select id="p-font-family" class="rib-select sm" title="Font Family"></select>
              <input id="p-font-size" type="number" min="8" max="120" value="24" class="rib-select xs" title="Font Size" />
              <button class="rib-icon" id="p-font-up" title="Increase Font Size">A+</button>
              <button class="rib-icon" id="p-font-dn" title="Decrease Font Size">A-</button>
              <button class="rib-icon" id="p-bold" title="Bold"><i data-lucide="bold"></i></button>
              <button class="rib-icon" id="p-italic" title="Italic"><i data-lucide="italic"></i></button>
              <button class="rib-icon" id="p-underline" title="Underline"><i data-lucide="underline"></i></button>
              <button class="rib-icon" id="p-bullets" title="Toggle Bullet List"><i data-lucide="list"></i></button>
              <label class="rib-color" title="Text Color"><span>A</span><input type="color" id="p-color" value="#F3F6FC" /></label>
              <label class="rib-color" title="Shape Fill"><i data-lucide="paint-bucket"></i><input type="color" id="p-fill" value="#1558C9" /></label>
              <button class="rib-icon" data-palign="left" title="Align Left"><i data-lucide="align-left"></i></button>
              <button class="rib-icon" data-palign="center" title="Align Center"><i data-lucide="align-center"></i></button>
              <button class="rib-icon" data-palign="right" title="Align Right"><i data-lucide="align-right"></i></button>
              <button class="rib-icon danger" id="p-del-el" title="Delete Selected Element"><i data-lucide="trash-2"></i></button>
            </div>
          </div>

          <!-- INSERT -->
          <div class="ribbon-row hidden" id="ptab-insert">
            <div class="ribbon-group">
              <button class="rib-btn" id="p-add-text"><i data-lucide="type"></i><span>Text Box</span></button>
              <button class="rib-btn" id="p-add-rect"><i data-lucide="square"></i><span>Rectangle</span></button>
              <button class="rib-btn" id="p-add-round"><i data-lucide="rectangle-horizontal"></i><span>Rounded Box</span></button>
              <button class="rib-btn" id="p-add-circle"><i data-lucide="circle"></i><span>Circle</span></button>
              <button class="rib-btn" id="p-add-triangle"><i data-lucide="triangle"></i><span>Triangle</span></button>
              <button class="rib-btn" id="p-add-arrow"><i data-lucide="arrow-right"></i><span>Arrow</span></button>
              <button class="rib-btn" id="p-add-table"><i data-lucide="table"></i><span>Table</span></button>
              <button class="rib-btn" id="p-add-img"><i data-lucide="image-plus"></i><span>Image</span></button>
              <button class="rib-btn" id="p-add-slidenum"><i data-lucide="hash"></i><span>Slide #</span></button>
              <button class="rib-btn" id="p-add-date"><i data-lucide="calendar"></i><span>Date</span></button>
              <input type="file" id="p-img-file" accept="image/*" class="hidden" />
              <input type="file" id="p-replace-img-file" accept="image/*" class="hidden" />
              <input type="file" id="p-bg-img-file" accept="image/*" class="hidden" />
            </div>
          </div>

          <!-- DESIGN -->
          <div class="ribbon-row hidden" id="ptab-design">
            <div class="ribbon-group">
              <button class="rib-btn" data-ptheme="obsidian">Obsidian Dark</button>
              <button class="rib-btn" data-ptheme="cobalt">Cobalt Executive</button>
              <button class="rib-btn" data-ptheme="minimal">Clean White</button>
              <button class="rib-btn" data-ptheme="emerald">Emerald Pro</button>
              <span class="rib-sep"></span>
              <label class="rib-color" title="Slide Background"><span>BG</span><input type="color" id="p-slide-bg" value="#0C1018" /></label>
              <button class="rib-btn" id="p-bg-img-btn"><i data-lucide="image"></i><span>Bg Image</span></button>
              <span class="rib-sep"></span>
              <select id="p-slide-ratio" class="rib-select sm" title="Slide Size">
                <option value="16:9">16:9 Widescreen</option>
                <option value="4:3">4:3 Standard</option>
              </select>
            </div>
          </div>

          <!-- TRANSITIONS -->
          <div class="ribbon-row hidden" id="ptab-transitions">
            <div class="ribbon-group">
              <span class="rib-lbl">Slide Transition:</span>
              <button class="rib-btn" data-ptrans="none">None</button>
              <button class="rib-btn" data-ptrans="fade">Fade</button>
              <button class="rib-btn" data-ptrans="slide">Slide</button>
              <button class="rib-btn" data-ptrans="zoom">Zoom</button>
              <button class="rib-btn cobalt" id="p-trans-all">Apply to All Slides</button>
            </div>
          </div>

          <!-- ANIMATIONS -->
          <div class="ribbon-row hidden" id="ptab-animations">
            <div class="ribbon-group">
              <span class="rib-lbl">Selected Element Entrance:</span>
              <button class="rib-btn" data-panim="none">None</button>
              <button class="rib-btn" data-panim="fadeIn">Fade In</button>
              <button class="rib-btn" data-panim="popIn">Pop In</button>
              <button class="rib-btn" data-panim="slideUp">Slide Up</button>
            </div>
          </div>

          <!-- REVIEW & AI -->
          <div class="ribbon-row hidden" id="ptab-review">
            <div class="ribbon-group">
              <button class="rib-btn cobalt" id="p-ai-deck-sum"><i data-lucide="list-checks"></i><span>AI Summarize Deck</span></button>
              <button class="rib-btn cobalt" id="p-ai-slide-fix"><i data-lucide="spell-check"></i><span>AI Fix Slide Grammar</span></button>
              <button class="rib-btn" id="p-ai-slide-trans"><i data-lucide="languages"></i><span>Translate Slide to Hindi</span></button>
            </div>
          </div>

          <!-- VIEW -->
          <div class="ribbon-row hidden" id="ptab-view">
            <div class="ribbon-group">
              <button class="rib-btn active" id="p-toggle-notes"><i data-lucide="sticky-note"></i><span>Speaker Notes</span></button>
              <button class="rib-btn" id="p-move-up"><i data-lucide="arrow-up"></i><span>Move Slide Up</span></button>
              <button class="rib-btn" id="p-move-dn"><i data-lucide="arrow-down"></i><span>Move Slide Down</span></button>
            </div>
          </div>
        </div>

        <div class="slides-body">
          <aside class="slides-sorter-pane">
            <div class="panel-subheader"><span id="p-slide-count">1 SLIDE</span></div>
            <div id="slides-sorter-list" class="slides-sorter-list"></div>
          </aside>

          <main class="slides-stage-wrap">
            <div class="slides-stage-center" id="slides-stage-center">
              <div id="slide-stage-scaler" class="slide-stage-scaler">
                <div id="slide-stage" class="slide-stage"></div>
              </div>
            </div>
            <div class="slides-notes-bar" id="p-notes-bar">
              <span class="field-label">SPEAKER NOTES</span>
              <textarea id="p-notes-input" rows="2" class="textarea-clean" placeholder="Add presenter speaker notes for this slide..."></textarea>
            </div>
          </main>

          <aside class="slides-inspector-pane" id="slides-inspector-pane">
            <div class="panel-subheader"><span>SLIDE EDITOR</span></div>
            <div id="p-insp-body" class="slides-insp-body"></div>
          </aside>
        </div>

        <footer class="office-statusbar">
          <div class="status-left">
            <span class="tool-hud-pill">SLIDES STUDIO</span>
            <span id="p-status-slide" class="tabular-nums">Slide 1 / 1</span>
          </div>
          <div class="status-right" style="display:flex;align-items:center;gap:8px;">
            <button id="p-zoom-out" class="icon-btn-sm" title="Zoom Out"><i data-lucide="zoom-out"></i></button>
            <span id="p-zoom-val" class="tabular-nums" style="min-width:40px;text-align:center;">100%</span>
            <button id="p-zoom-in" class="icon-btn-sm" title="Zoom In"><i data-lucide="zoom-in"></i></button>
            <button id="p-zoom-fit" class="btn-ghost sm">Fit</button>
          </div>
        </footer>

        <!-- FULLSCREEN PRESENTER OVERLAY -->
        <div id="p-presenter-overlay" class="presenter-overlay hidden">
          <div id="p-presenter-stage" class="presenter-stage"></div>
          <div class="presenter-hud">
            <button id="p-pres-prev" class="icon-btn-sm"><i data-lucide="chevron-left"></i></button>
            <span id="p-pres-counter" class="tabular-nums">1 / 1</span>
            <button id="p-pres-next" class="icon-btn-sm"><i data-lucide="chevron-right"></i></button>
            <button id="p-pres-exit" class="btn-danger-soft sm">Exit (Esc)</button>
          </div>
        </div>
      `;

      window.OrbitOfficeRouter.activateStudio('slides', this.filename, {
        undo: () => this.undo(),
        redo: () => this.redo(),
        getHistoryState: () => ({ canUndo: this.undoStack.length > 1, canRedo: this.redoStack.length > 0 }),
        rename: (newName) => { this.filename = newName; this.schedulePersist(); },
        exportDoc: () => this.exportAs('pptx'),
        getTextForAI: () => this.slides.map((s, i) => `Slide ${i + 1}:\n` + s.elements.map((e) => e.text || '').join('\n')).join('\n\n'),
        zoomBy: (d) => this.setZoom((this.zoom || 100) + d),
        resetZoom: () => this.setZoom(100),
      });

      if (window.OrbitFontManager) {
        const allSlideFonts = [...(this.fontsUsed || [])];
        this.slides.forEach((s) => s.elements.forEach((e) => { if (e.fontFamily) allSlideFonts.push(e.fontFamily); }));
        window.OrbitFontManager.ensureFontsLoaded(allSlideFonts);
        window.OrbitFontManager.populateFontSelect($('p-font-family'), allSlideFonts);
      }

      this.renderAllPanes();
      this.bindEvents();
      window.ORBIT_STUDIO.refreshIcons();
    },

    renderAllPanes() {
      this.renderSorter();
      this.renderStage();
      this.renderInspector();
    },

    _buildElementHTML(el, interactive = false) {
      const rot = el.rotation ? `transform:rotate(${el.rotation}deg);` : '';
      const op = el.opacity !== undefined && el.opacity < 1 ? `opacity:${el.opacity};` : '';
      const base = `position:absolute;left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px;${rot}${op}`;

      if (el.type === 'image') {
        return `<div style="${base}"><img src="${el.src}" draggable="false" style="width:100%;height:100%;object-fit:contain;" /></div>`;
      }
      if (el.type === 'table') {
        const rowsHtml = (el.rows || [])
          .map((row, ri) => `<tr>${row.map((cell) => `<${ri === 0 ? 'th' : 'td'} style="border:1px solid #CBD5E1;padding:3px 5px;background:${ri === 0 ? '#E2E8F0' : '#FFFFFF'};color:#0F172A;">${String(cell).replace(/</g, '&lt;')}</${ri === 0 ? 'th' : 'td'}>`).join('')}</tr>`)
          .join('');
        return `<div style="${base}"><table style="width:100%;height:100%;border-collapse:collapse;font-size:11px;">${rowsHtml}</table></div>`;
      }
      const br = el.type === 'circle' ? 'border-radius:50%;' : el.type === 'roundRect' ? 'border-radius:14px;' : '';
      const bg = el.fill && el.fill !== 'transparent' ? `background:${el.fill};` : '';
      const st = el.stroke && el.stroke !== 'transparent' ? `border:2px solid ${el.stroke};` : '';
      const va = el.vAlign === 'middle' ? 'center' : el.vAlign === 'bottom' ? 'flex-end' : 'flex-start';
      const inner = el.richHtml
        ? el.richHtml
        : `<span style="font-family:'${el.fontFamily || 'Inter'}',sans-serif;font-size:${el.fontSize || 18}px;color:${el.color || '#0F172A'};font-weight:${el.bold ? 700 : 400};font-style:${el.italic ? 'italic' : 'normal'};text-decoration:${el.underline ? 'underline' : 'none'};">${(el.text || '').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</span>`;

      return `<div style="${base}${br}${bg}${st}display:flex;align-items:${va};padding:4px 6px;overflow:hidden;"><div style="width:100%;text-align:${el.align || 'left'};word-break:break-word;">${inner}</div></div>`;
    },

    renderSorter() {
      const list = $('slides-sorter-list');
      if (!list) return;
      $('p-slide-count').textContent = `${this.slides.length} ${this.slides.length === 1 ? 'SLIDE' : 'SLIDES'}`;
      const thumbW = 166;
      const thumbScale = thumbW / this.width;
      const thumbH = Math.round(this.height * thumbScale);

      list.innerHTML = this.slides
        .map((sl, idx) => {
          const bgStyle = sl.bgImage
            ? `background: url('${sl.bgImage}') center/cover no-repeat;`
            : `background: ${sl.bg || '#FFFFFF'};`;
          const elsHtml = (sl.elements || []).map((el) => this._buildElementHTML(el, false)).join('');
          return `
            <div class="slide-thumb-card ${idx === this.activeIdx ? 'active' : ''}" data-sidx="${idx}">
              <span class="slide-num tabular-nums">${idx + 1}</span>
              <div class="slide-mini-wrap" style="width:${thumbW}px;height:${thumbH}px;">
                <div class="slide-mini-canvas" style="width:${this.width}px;height:${this.height}px;transform:scale(${thumbScale});transform-origin:top left;${bgStyle}">
                  ${elsHtml}
                </div>
              </div>
            </div>
          `;
        })
        .join('');

      list.querySelectorAll('.slide-thumb-card').forEach((card) => {
        card.onclick = () => {
          this.activeIdx = Number(card.dataset.sidx);
          this.selectedElId = null;
          this.renderAllPanes();
        };
      });
    },

    setZoom(val) {
      this.zoom = Math.min(250, Math.max(40, Math.round(val)));
      if ($('p-zoom-val')) $('p-zoom-val').textContent = `${this.zoom}%`;
      this.renderStage();
    },

    computeStageScale() {
      const wrap = $('slides-stage-center');
      if (!wrap) return 1;
      const availW = Math.max(320, wrap.clientWidth - 36);
      const availH = Math.max(220, wrap.clientHeight - 28);
      const base = Math.min(availW / this.width, availH / this.height, 1.1);
      return base * ((this.zoom || 100) / 100);
    },

    renderStage() {
      const stage = $('slide-stage');
      const scaler = $('slide-stage-scaler');
      const sl = this.activeSlide();
      if (!stage || !sl) return;

      const scale = this.computeStageScale();
      this.stageScale = scale;
      if (scaler) {
        scaler.style.width = `${Math.round(this.width * scale)}px`;
        scaler.style.height = `${Math.round(this.height * scale)}px`;
      }

      stage.style.width = `${this.width}px`;
      stage.style.height = `${this.height}px`;
      stage.style.transform = `scale(${scale})`;
      stage.style.transformOrigin = 'top left';
      stage.style.backgroundColor = sl.bg || '#FFFFFF';
      stage.style.backgroundImage = sl.bgImage ? `url('${sl.bgImage}')` : 'none';
      stage.style.backgroundSize = 'cover';
      stage.style.backgroundPosition = 'center';

      if ($('p-notes-input')) $('p-notes-input').value = sl.notes || '';
      if ($('p-slide-bg')) $('p-slide-bg').value = sl.bg || '#0C1018';
      if ($('p-status-slide')) $('p-status-slide').textContent = `Slide ${this.activeIdx + 1} / ${this.slides.length}`;

      stage.innerHTML = '';
      for (const el of sl.elements) {
        const div = document.createElement('div');
        div.className = `slide-el ${el.id === this.selectedElId ? 'selected' : ''}`;
        div.dataset.elid = el.id;
        div.style.left = `${el.x}px`;
        div.style.top = `${el.y}px`;
        div.style.width = `${el.w}px`;
        div.style.height = `${el.h}px`;
        if (el.rotation) div.style.transform = `rotate(${el.rotation}deg)`;
        if (el.opacity !== undefined && el.opacity < 1) div.style.opacity = String(el.opacity);

        const va = el.vAlign === 'middle' ? 'center' : el.vAlign === 'bottom' ? 'flex-end' : 'flex-start';
        div.style.alignItems = va;

        if (el.type === 'image') {
          const img = document.createElement('img');
          img.src = el.src;
          img.draggable = false;
          img.style.width = '100%';
          img.style.height = '100%';
          img.style.objectFit = 'contain';
          div.appendChild(img);
        } else if (el.type === 'table') {
          const tbl = document.createElement('table');
          tbl.style.width = '100%';
          tbl.style.height = '100%';
          tbl.style.borderCollapse = 'collapse';
          tbl.style.fontSize = '12px';
          tbl.style.color = '#0F172A';
          tbl.innerHTML = (el.rows || [])
            .map((row, ri) => `<tr>${row.map((cell, ci) => `<${ri === 0 ? 'th' : 'td'} contenteditable="true" data-tr="${ri}" data-tc="${ci}" style="border:1px solid #CBD5E1;padding:4px 6px;background:${ri === 0 ? '#E2E8F0' : '#FFFFFF'};outline:none;">${String(cell).replace(/</g, '&lt;')}</${ri === 0 ? 'th' : 'td'}>`).join('')}</tr>`)
            .join('');
          tbl.querySelectorAll('th, td').forEach((cellEl) => {
            cellEl.onblur = () => {
              const r = Number(cellEl.dataset.tr);
              const c = Number(cellEl.dataset.tc);
              if (el.rows?.[r]) el.rows[r][c] = cellEl.innerText;
              this.pushHistory();
              this.renderSorter();
              this.schedulePersist();
            };
          });
          div.appendChild(tbl);
        } else {
          if (el.fill && el.fill !== 'transparent') div.style.background = el.fill;
          if (el.stroke && el.stroke !== 'transparent') div.style.border = `2px solid ${el.stroke}`;
          if (el.type === 'circle') div.style.borderRadius = '50%';
          else if (el.type === 'roundRect') div.style.borderRadius = '14px';

          const txtDiv = document.createElement('div');
          txtDiv.className = 'slide-el-text';
          txtDiv.style.fontSize = `${el.fontSize || 18}px`;
          txtDiv.style.fontFamily = `'${el.fontFamily || 'Inter'}', sans-serif`;
          txtDiv.style.color = el.color || '#0F172A';
          txtDiv.style.fontWeight = el.bold ? '700' : '400';
          txtDiv.style.fontStyle = el.italic ? 'italic' : 'normal';
          txtDiv.style.textDecoration = el.underline ? 'underline' : 'none';
          txtDiv.style.textAlign = el.align || 'left';
          if (el.richHtml) {
            txtDiv.innerHTML = el.richHtml;
          } else {
            txtDiv.innerText = el.text || '';
          }
          div.appendChild(txtDiv);

          div.ondblclick = (e) => {
            e.stopPropagation();
            txtDiv.contentEditable = 'true';
            txtDiv.focus();
            txtDiv.onblur = () => {
              txtDiv.contentEditable = 'false';
              el.text = txtDiv.innerText;
              el.richHtml = txtDiv.innerHTML;
              this.pushHistory();
              this.renderSorter();
              this.renderInspector();
              this.schedulePersist();
            };
          };
        }

        if (el.id === this.selectedElId) {
          const handle = document.createElement('div');
          handle.className = 'slide-resize-handle';
          handle.style.touchAction = 'none';
          handle.onpointerdown = (e) => {
            e.stopPropagation();
            const sx = e.clientX, sy = e.clientY, sw = el.w, sh = el.h, sc = this.stageScale || 1;
            const onMove = (ev) => {
              el.w = Math.max(30, Math.round(sw + (ev.clientX - sx) / sc));
              el.h = Math.max(24, Math.round(sh + (ev.clientY - sy) / sc));
              div.style.width = `${el.w}px`;
              div.style.height = `${el.h}px`;
            };
            const onUp = () => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
              this.pushHistory();
              this.renderSorter();
              this.schedulePersist();
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          };
          div.appendChild(handle);
        }

        div.style.touchAction = 'none';
        div.onpointerdown = (e) => {
          if (e.target.isContentEditable) return;
          e.stopPropagation();
          this.selectedElId = el.id;
          this.syncInspectorFromSelected(el);
          this.renderStage();
          this.renderInspector();

          const sx = e.clientX, sy = e.clientY, ox = el.x, oy = el.y, sc = this.stageScale || 1;
          const onMove = (ev) => {
            el.x = Math.round(ox + (ev.clientX - sx) / sc);
            el.y = Math.round(oy + (ev.clientY - sy) / sc);
            const curDiv = stage.querySelector(`[data-elid="${el.id}"]`);
            if (curDiv) {
              curDiv.style.left = `${el.x}px`;
              curDiv.style.top = `${el.y}px`;
            }
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            this.pushHistory();
            this.renderSorter();
            this.schedulePersist();
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
        };

        stage.appendChild(div);
      }
    },

    renderInspector() {
      const body = $('p-insp-body');
      if (!body) return;
      const sl = this.activeSlide();
      const el = this.selectedEl();

      if (!el) {
        body.innerHTML = `
          <div class="info-card">
            <div class="info-title"><i data-lucide="presentation"></i><span>Slide ${this.activeIdx + 1} Properties</span></div>
            <div class="muted-text">Click any text, image, or shape on the slide to edit, or add new elements below.</div>
          </div>
          <span class="field-label">ADD TO SLIDE</span>
          <div class="grid-2">
            <button class="btn-cobalt-soft" id="pi-add-text"><i data-lucide="type"></i><span>Text Box</span></button>
            <button class="btn-cobalt-soft" id="pi-add-img"><i data-lucide="image-plus"></i><span>Image</span></button>
            <button class="btn-secondary" id="pi-add-rect"><i data-lucide="square"></i><span>Shape</span></button>
            <button class="btn-secondary" id="pi-add-table"><i data-lucide="table"></i><span>Table</span></button>
          </div>
          <hr class="sep" />
          <span class="field-label">SLIDE BACKGROUND</span>
          <div class="color-row">
            <span class="muted-text">Color</span>
            <input type="color" id="pi-bg-color" value="${sl?.bg || '#FFFFFF'}" class="color-input-sm" />
          </div>
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-bg-img"><i data-lucide="image"></i><span>Bg Image</span></button>
            ${sl?.bgImage ? '<button class="btn-danger-soft" id="pi-bg-clear">Clear</button>' : ''}
          </div>
        `;
        $('pi-add-text').onclick = () => this.addElement('text');
        $('pi-add-img').onclick = () => $('p-img-file').click();
        $('pi-add-rect').onclick = () => this.addElement('roundRect');
        $('pi-add-table').onclick = () => this.addTableElement();
        $('pi-bg-color').oninput = (e) => { sl.bg = e.target.value; this.renderAllPanes(); this.schedulePersist(); };
        $('pi-bg-img').onclick = () => $('p-bg-img-file').click();
        if ($('pi-bg-clear')) {
          $('pi-bg-clear').onclick = () => { sl.bgImage = null; this.renderAllPanes(); this.schedulePersist(); };
        }
        window.ORBIT_STUDIO.refreshIcons();
        return;
      }

      if (el.type === 'image') {
        body.innerHTML = `
          <div class="info-card">
            <div class="info-title"><i data-lucide="image"></i><span>Image Selected</span></div>
            <div class="muted-text tabular-nums">X: ${el.x} • Y: ${el.y} • ${el.w}×${el.h}</div>
          </div>
          <button class="btn-lime full" id="pi-replace-img"><i data-lucide="refresh-cw"></i><span>Replace Image</span></button>
          <div class="grid-2">
            <div><label class="sub-label">Width</label><input id="pi-el-w" type="number" class="input-clean tabular-nums" value="${el.w}" /></div>
            <div><label class="sub-label">Height</label><input id="pi-el-h" type="number" class="input-clean tabular-nums" value="${el.h}" /></div>
          </div>
          <div class="field-label-row"><label class="sub-label">Opacity</label><span class="lime-text tabular-nums">${Math.round((el.opacity ?? 1) * 100)}%</span></div>
          <input id="pi-el-op" type="range" min="0.1" max="1" step="0.05" value="${el.opacity ?? 1}" class="range-accent" />
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-el-front"><i data-lucide="bring-to-front"></i><span>Front</span></button>
            <button class="btn-secondary flex-1" id="pi-el-back"><i data-lucide="send-to-back"></i><span>Back</span></button>
          </div>
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-el-dup"><i data-lucide="copy"></i><span>Duplicate</span></button>
            <button class="btn-danger-soft" id="pi-el-del"><i data-lucide="trash-2"></i><span>Delete</span></button>
          </div>
        `;
        $('pi-replace-img').onclick = () => $('p-replace-img-file').click();
        $('pi-el-w').onchange = (e) => { el.w = Math.max(20, Number(e.target.value) || el.w); this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-h').onchange = (e) => { el.h = Math.max(20, Number(e.target.value) || el.h); this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-op').oninput = (e) => { el.opacity = Number(e.target.value); this.renderStage(); this.renderSorter(); this.schedulePersist(); };
      } else if (el.type === 'table') {
        body.innerHTML = `
          <div class="info-card">
            <div class="info-title"><i data-lucide="table"></i><span>Table Selected</span></div>
            <div class="muted-text">Click any cell on the slide to edit text directly.</div>
          </div>
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-tbl-row">+ Row</button>
            <button class="btn-secondary flex-1" id="pi-tbl-col">+ Col</button>
          </div>
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-el-front">Front</button>
            <button class="btn-secondary flex-1" id="pi-el-back">Back</button>
          </div>
          <button class="btn-danger-soft full" id="pi-el-del"><i data-lucide="trash-2"></i><span>Delete Table</span></button>
        `;
        $('pi-tbl-row').onclick = () => {
          const cols = (el.rows?.[0] || ['']).length;
          el.rows.push(Array(cols).fill(''));
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
        $('pi-tbl-col').onclick = () => {
          (el.rows || []).forEach((r) => r.push(''));
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
      } else {
        body.innerHTML = `
          <div class="field-group">
            <span class="field-label">EDIT TEXT CONTENT</span>
            <textarea id="pi-el-text" rows="4" class="textarea-clean" placeholder="Type text here..."></textarea>
            <button id="pi-el-ai-polish" class="btn-ai full"><i data-lucide="sparkles"></i><span>AI Polish Text</span></button>
          </div>
          <div class="grid-2">
            <div><label class="sub-label">Size (pt)</label><input id="pi-el-fs" type="number" min="8" max="120" class="input-clean tabular-nums" value="${el.fontSize || 18}" /></div>
            <div><label class="sub-label">Text Color</label><input id="pi-el-color" type="color" class="input-clean" style="height:36px;padding:2px" value="${el.color || '#0F172A'}" /></div>
          </div>
          <div class="grid-2">
            <div><label class="sub-label">Fill Color</label><input id="pi-el-fill" type="color" class="input-clean" style="height:36px;padding:2px" value="${el.fill && el.fill !== 'transparent' ? el.fill : '#1558C9'}" /></div>
            <div><label class="sub-label">Clear Fill</label><button id="pi-el-nofill" class="btn-secondary full">Transparent</button></div>
          </div>
          <div class="field-label-row"><label class="sub-label">Opacity</label><span class="lime-text tabular-nums">${Math.round((el.opacity ?? 1) * 100)}%</span></div>
          <input id="pi-el-op" type="range" min="0.1" max="1" step="0.05" value="${el.opacity ?? 1}" class="range-accent" />
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-el-front"><i data-lucide="bring-to-front"></i><span>Front</span></button>
            <button class="btn-secondary flex-1" id="pi-el-back"><i data-lucide="send-to-back"></i><span>Back</span></button>
          </div>
          <div class="btn-row">
            <button class="btn-secondary flex-1" id="pi-el-dup"><i data-lucide="copy"></i><span>Duplicate</span></button>
            <button class="btn-danger-soft" id="pi-el-del"><i data-lucide="trash-2"></i><span>Delete</span></button>
          </div>
        `;
        $('pi-el-text').value = el.text || '';
        $('pi-el-text').oninput = (e) => {
          el.text = e.target.value;
          el.richHtml = null; // Plain edit overrides rich runs cleanly
          const div = document.querySelector(`#slide-stage [data-elid="${el.id}"] .slide-el-text`);
          if (div) div.innerText = el.text;
          this.renderSorter();
          this.schedulePersist();
        };
        $('pi-el-ai-polish').onclick = async () => {
          if (!el.text?.trim()) return;
          const S = window.ORBIT_STUDIO;
          await S.runLockedTask(null, 'ORBIT AI...', 'Polishing slide text...', async (tid) => {
            const res = await fetch('/api/ai/assist', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ task: 'rewrite', text: el.text }),
            });
            if (!res.ok) throw new Error(await res.text());
            const d = await res.json();
            const polished = (Array.isArray(d.variants) && d.variants[0]?.text) || d.corrected_text || el.text;
            el.text = polished;
            el.richHtml = null;
            $('pi-el-text').value = polished;
            this.pushHistory();
            this.renderAllPanes();
            this.schedulePersist();
            S.updateToast(tid, 'Slide text polished with ORBIT AI!', 'success');
          });
        };
        $('pi-el-fs').onchange = (e) => { el.fontSize = Number(e.target.value) || 18; el.richHtml = null; this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-color').oninput = (e) => { el.color = e.target.value; el.richHtml = null; this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-fill').oninput = (e) => { el.fill = e.target.value; this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-nofill').onclick = () => { el.fill = 'transparent'; this.pushHistory(); this.renderAllPanes(); this.schedulePersist(); };
        $('pi-el-op').oninput = (e) => { el.opacity = Number(e.target.value); this.renderStage(); this.renderSorter(); this.schedulePersist(); };
      }

      if ($('pi-el-front')) {
        $('pi-el-front').onclick = () => {
          sl.elements = sl.elements.filter((x) => x.id !== el.id);
          sl.elements.push(el);
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
      }
      if ($('pi-el-back')) {
        $('pi-el-back').onclick = () => {
          sl.elements = sl.elements.filter((x) => x.id !== el.id);
          sl.elements.unshift(el);
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
      }
      if ($('pi-el-dup')) {
        $('pi-el-dup').onclick = () => {
          const copy = JSON.parse(JSON.stringify(el));
          copy.id = `el_${Date.now()}`;
          copy.x += 24;
          copy.y += 24;
          sl.elements.push(copy);
          this.selectedElId = copy.id;
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
      }
      if ($('pi-el-del')) {
        $('pi-el-del').onclick = () => {
          sl.elements = sl.elements.filter((x) => x.id !== el.id);
          this.selectedElId = null;
          this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
        };
      }
      window.ORBIT_STUDIO.refreshIcons();
    },

    syncInspectorFromSelected(el) {
      if (!el) return;
      if ($('p-font-size') && el.fontSize) $('p-font-size').value = el.fontSize;
      if ($('p-font-family') && el.fontFamily) $('p-font-family').value = el.fontFamily;
      if ($('p-color') && el.color) $('p-color').value = el.color;
    },

    addTableElement() {
      const sl = this.activeSlide();
      const id = `el_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      sl.elements.push({
        id, type: 'table', x: 100, y: 120, w: 480, h: 180,
        rows: [
          ['Column 1', 'Column 2', 'Column 3'],
          ['Data 1', 'Data 2', 'Data 3'],
          ['Data 4', 'Data 5', 'Data 6'],
        ],
      });
      this.selectedElId = id;
      this.pushHistory();
      this.renderAllPanes();
      this.schedulePersist();
    },

    addElement(type, defaultText = null) {
      const sl = this.activeSlide();
      const id = `el_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const isDark = (sl.bg || '#FFFFFF').toLowerCase() !== '#ffffff';
      const el = {
        id,
        type,
        x: 120,
        y: 120,
        w: type === 'circle' ? 140 : 280,
        h: type === 'circle' ? 140 : (type === 'text' ? 70 : 110),
        text: defaultText !== null ? defaultText : (type === 'text' ? 'Double-click to edit text' : ''),
        fontSize: 22,
        fontFamily: 'Inter',
        color: isDark ? '#F3F6FC' : '#0F172A',
        bold: false,
        italic: false,
        align: 'left',
        vAlign: 'top',
        fill: type === 'text' ? 'transparent' : '#1558C9',
        stroke: type === 'text' ? 'transparent' : '#D4FF24',
      };
      sl.elements.push(el);
      this.selectedElId = id;
      this.pushHistory();
      this.renderAllPanes();
      this.schedulePersist();
    },

    openPresenter() {
      const ov = $('p-presenter-overlay');
      const st = $('p-presenter-stage');
      if (!ov || !st) return;
      let idx = this.activeIdx;
      const drawPres = () => {
        const sl = this.slides[idx];
        $('p-pres-counter').textContent = `${idx + 1} / ${this.slides.length}`;
        st.style.width = `${this.width}px`;
        st.style.height = `${this.height}px`;
        st.style.backgroundColor = sl.bg || '#FFFFFF';
        st.style.backgroundImage = sl.bgImage ? `url('${sl.bgImage}')` : 'none';
        st.style.backgroundSize = 'cover';
        st.style.backgroundPosition = 'center';
        st.innerHTML = (sl.elements || []).map((el) => this._buildElementHTML(el, false)).join('');
      };
      ov.classList.remove('hidden');
      drawPres();
      $('p-pres-prev').onclick = () => { idx = Math.max(0, idx - 1); drawPres(); };
      $('p-pres-next').onclick = () => { idx = Math.min(this.slides.length - 1, idx + 1); drawPres(); };
      $('p-pres-exit').onclick = () => ov.classList.add('hidden');
    },

    async exportAs(fmt) {
      const S = window.ORBIT_STUDIO;
      await S.runLockedTask(null, 'Exporting...', `Generating ${fmt.toUpperCase()}...`, async (tid) => {
        const res = await fetch('/api/office/slides/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: this.filename,
            slides: this.slides,
            width: this.width,
            height: this.height,
            format: fmt,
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

    bindEvents() {
      document.querySelectorAll('#slides-studio-view .rib-tab').forEach((tab) => {
        tab.onclick = () => {
          document.querySelectorAll('#slides-studio-view .rib-tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          ['home', 'insert', 'design', 'transitions', 'animations', 'review', 'view'].forEach((k) => {
            const pane = $(`ptab-${k}`);
            if (pane) pane.classList.toggle('hidden', k !== tab.dataset.ptab);
          });
        };
      });

      $('slide-stage').onmousedown = () => {
        this.selectedElId = null;
        this.renderStage();
        this.renderInspector();
      };

      $('p-new-slide').onclick = () => {
        const curBg = this.activeSlide()?.bg || '#0C1018';
        const fg = curBg.toLowerCase() === '#ffffff' ? '#0F172A' : '#F3F6FC';
        const layout = $('p-layout-picker')?.value || 'content';
        let els = [];
        if (layout === 'title') {
          els = [
            { id: `el_${Date.now()}_t`, type: 'text', x: 80, y: 170, w: this.width - 160, h: 90, text: 'Presentation Title', fontSize: 40, fontFamily: 'Space Grotesk', color: fg, bold: true, align: 'center', vAlign: 'middle', fill: 'transparent', stroke: 'transparent' },
            { id: `el_${Date.now()}_s`, type: 'text', x: 160, y: 270, w: this.width - 320, h: 60, text: 'Subtitle or Presenter Name', fontSize: 20, fontFamily: 'Inter', color: fg, align: 'center', vAlign: 'middle', fill: 'transparent', stroke: 'transparent' },
          ];
        } else if (layout === 'two') {
          els = [
            { id: `el_${Date.now()}_t`, type: 'text', x: 64, y: 40, w: this.width - 128, h: 60, text: 'Two-Column Slide', fontSize: 30, fontFamily: 'Space Grotesk', color: fg, bold: true, align: 'left', vAlign: 'top', fill: 'transparent', stroke: 'transparent' },
            { id: `el_${Date.now()}_l`, type: 'text', x: 64, y: 120, w: (this.width - 160) / 2, h: 320, text: '• Left column point 1\n• Left column point 2', fontSize: 18, fontFamily: 'Inter', color: fg, align: 'left', vAlign: 'top', fill: 'transparent', stroke: 'transparent' },
            { id: `el_${Date.now()}_r`, type: 'text', x: 96 + (this.width - 160) / 2, y: 120, w: (this.width - 160) / 2, h: 320, text: '• Right column point 1\n• Right column point 2', fontSize: 18, fontFamily: 'Inter', color: fg, align: 'left', vAlign: 'top', fill: 'transparent', stroke: 'transparent' },
          ];
        } else if (layout === 'content') {
          els = [
            { id: `el_${Date.now()}_t`, type: 'text', x: 64, y: 48, w: this.width - 128, h: 64, text: 'Slide Title', fontSize: 32, fontFamily: 'Space Grotesk', color: fg, bold: true, align: 'left', vAlign: 'top', fill: 'transparent', stroke: 'transparent' },
            { id: `el_${Date.now()}_b`, type: 'text', x: 64, y: 132, w: this.width - 128, h: 300, text: '• Click to add your key points here', fontSize: 20, fontFamily: 'Inter', color: fg, align: 'left', vAlign: 'top', fill: 'transparent', stroke: 'transparent' },
          ];
        }
        this.slides.splice(this.activeIdx + 1, 0, { id: `slide_${Date.now()}`, bg: curBg, notes: '', elements: els });
        this.activeIdx += 1;
        this.pushHistory();
        this.renderAllPanes();
        this.schedulePersist();
      };

      $('p-dup-slide').onclick = () => {
        const copy = JSON.parse(JSON.stringify(this.activeSlide()));
        copy.id = `slide_${Date.now()}`;
        this.slides.splice(this.activeIdx + 1, 0, copy);
        this.activeIdx += 1;
        this.pushHistory();
        this.renderAllPanes();
        this.schedulePersist();
      };

      $('p-del-slide').onclick = () => {
        if (this.slides.length <= 1) return window.ORBIT_STUDIO.showToast('Cannot delete the only slide', 'error');
        this.slides.splice(this.activeIdx, 1);
        this.activeIdx = Math.max(0, this.activeIdx - 1);
        this.selectedElId = null;
        this.pushHistory();
        this.renderAllPanes();
        this.schedulePersist();
      };

      const updateSel = (patch, clearRich = false) => {
        const el = this.selectedEl();
        if (!el) return;
        Object.assign(el, patch);
        if (clearRich) el.richHtml = null;
        this.pushHistory();
        this.renderAllPanes();
        this.schedulePersist();
      };

      $('p-font-family').onchange = (e) => updateSel({ fontFamily: e.target.value }, true);
      $('p-font-size').onchange = (e) => updateSel({ fontSize: Number(e.target.value) }, true);
      $('p-font-up').onclick = () => { const el = this.selectedEl(); if (el) updateSel({ fontSize: Math.min(120, (el.fontSize || 18) + 2) }, true); };
      $('p-font-dn').onclick = () => { const el = this.selectedEl(); if (el) updateSel({ fontSize: Math.max(8, (el.fontSize || 18) - 2) }, true); };
      $('p-bold').onclick = () => { const el = this.selectedEl(); if (el) updateSel({ bold: !el.bold }, true); };
      $('p-italic').onclick = () => { const el = this.selectedEl(); if (el) updateSel({ italic: !el.italic }, true); };
      $('p-underline').onclick = () => { const el = this.selectedEl(); if (el) updateSel({ underline: !el.underline }, true); };
      $('p-bullets').onclick = () => {
        const el = this.selectedEl();
        if (!el) return;
        const lines = (el.text || '').split('\n').map((ln) => (ln.startsWith('• ') ? ln.slice(2) : `• ${ln}`));
        updateSel({ text: lines.join('\n') }, true);
      };
      $('p-color').oninput = (e) => updateSel({ color: e.target.value }, true);
      $('p-fill').oninput = (e) => updateSel({ fill: e.target.value });
      document.querySelectorAll('#slides-studio-view [data-palign]').forEach((b) => {
        b.onclick = () => updateSel({ align: b.dataset.palign }, true);
      });
      $('p-del-el').onclick = () => {
        const sl = this.activeSlide();
        if (!sl || !this.selectedElId) return;
        sl.elements = sl.elements.filter((e) => e.id !== this.selectedElId);
        this.selectedElId = null;
        this.pushHistory();
        this.renderAllPanes();
        this.schedulePersist();
      };

      $('p-q-add-text').onclick = () => this.addElement('text');
      $('p-q-add-img').onclick = () => $('p-img-file').click();
      $('p-q-add-rect').onclick = () => this.addElement('roundRect');
      $('p-q-add-table').onclick = () => this.addTableElement();
      $('p-add-text').onclick = () => this.addElement('text');
      $('p-add-rect').onclick = () => this.addElement('rect');
      $('p-add-round').onclick = () => this.addElement('roundRect');
      $('p-add-circle').onclick = () => this.addElement('circle');
      $('p-add-triangle').onclick = () => this.addElement('triangle');
      $('p-add-arrow').onclick = () => this.addElement('arrow');
      $('p-add-table').onclick = () => this.addTableElement();
      $('p-add-img').onclick = () => $('p-img-file').click();
      $('p-add-slidenum').onclick = () => this.addElement('text', `Slide ${this.activeIdx + 1}`);
      $('p-add-date').onclick = () => this.addElement('text', new Date().toLocaleDateString());

      $('p-img-file').onchange = (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => {
          const newId = `el_${Date.now()}`;
          this.activeSlide().elements.push({ id: newId, type: 'image', x: 180, y: 120, w: 320, h: 220, src: r.result });
          this.selectedElId = newId;
          this.pushHistory();
          this.renderAllPanes();
          this.schedulePersist();
        };
        r.readAsDataURL(f);
        e.target.value = '';
      };
      $('p-replace-img-file').onchange = (e) => {
        const f = e.target.files?.[0];
        const el = this.selectedEl();
        if (!f || !el || el.type !== 'image') return;
        const r = new FileReader();
        r.onload = () => {
          el.src = r.result;
          this.pushHistory();
          this.renderAllPanes();
          this.schedulePersist();
        };
        r.readAsDataURL(f);
        e.target.value = '';
      };
      $('p-bg-img-file').onchange = (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => {
          this.activeSlide().bgImage = r.result;
          this.pushHistory();
          this.renderAllPanes();
          this.schedulePersist();
        };
        r.readAsDataURL(f);
        e.target.value = '';
      };
      $('p-bg-img-btn').onclick = () => $('p-bg-img-file').click();

      document.querySelectorAll('#slides-studio-view [data-ptheme]').forEach((b) => {
        b.onclick = () => {
          const th = SLIDE_THEMES[b.dataset.ptheme];
          if (!th) return;
          const sl = this.activeSlide();
          sl.bg = th.bg;
          sl.elements.forEach((el) => { if (el.type === 'text') { el.color = th.text; el.richHtml = null; } });
          this.pushHistory();
          this.renderAllPanes();
          this.schedulePersist();
        };
      });

      $('p-slide-bg').oninput = (e) => {
        this.activeSlide().bg = e.target.value;
        this.renderAllPanes();
        this.schedulePersist();
      };
      $('p-slide-ratio').onchange = (e) => {
        this.width = e.target.value === '4:3' ? 960 : 1280;
        this.height = 720;
        this.renderAllPanes();
        this.schedulePersist();
      };

      document.querySelectorAll('#slides-studio-view [data-ptrans]').forEach((b) => {
        b.onclick = () => {
          this.activeSlide().transition = b.dataset.ptrans;
          window.ORBIT_STUDIO.showToast(`Transition set: ${b.dataset.ptrans}`, 'success');
          this.schedulePersist();
        };
      });
      $('p-trans-all').onclick = () => {
        const t = this.activeSlide().transition || 'fade';
        this.slides.forEach((s) => { s.transition = t; });
        window.ORBIT_STUDIO.showToast(`Applied ${t} transition to all slides`, 'success');
        this.schedulePersist();
      };

      document.querySelectorAll('#slides-studio-view [data-panim]').forEach((b) => {
        b.onclick = () => updateSel({ animation: b.dataset.panim });
      });

      // Review & AI
      $('p-ai-deck-sum').onclick = () => {
        if ($('btn-ai')) $('btn-ai').click();
      };
      $('p-ai-slide-fix').onclick = async () => {
        const sl = this.activeSlide();
        const texts = sl.elements.filter((e) => e.text).map((e) => e.text);
        if (!texts.length) return;
        await window.ORBIT_STUDIO.runLockedTask(null, 'ORBIT AI...', 'Fixing slide grammar...', async (tid) => {
          const res = await fetch('/api/ai/assist', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ task: 'grammar', lines: texts }),
          });
          if (!res.ok) throw new Error(await res.text());
          const d = await res.json();
          if (Array.isArray(d.aligned_lines)) {
            let i = 0;
            sl.elements.forEach((e) => { if (e.text) { e.text = d.aligned_lines[i++]; e.richHtml = null; } });
            this.pushHistory();
            this.renderAllPanes();
            this.schedulePersist();
          }
          window.ORBIT_STUDIO.updateToast(tid, 'Slide grammar fixed!', 'success');
        });
      };
      $('p-ai-slide-trans').onclick = async () => {
        const sl = this.activeSlide();
        const texts = sl.elements.filter((e) => e.text).map((e) => e.text);
        if (!texts.length) return;
        await window.ORBIT_STUDIO.runLockedTask(null, 'ORBIT AI...', 'Translating slide...', async (tid) => {
          const res = await fetch('/api/ai/assist', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ task: 'translate', target_lang: 'Hindi', lines: texts }),
          });
          if (!res.ok) throw new Error(await res.text());
          const d = await res.json();
          if (Array.isArray(d.aligned_lines)) {
            let i = 0;
            sl.elements.forEach((e) => { if (e.text) { e.text = d.aligned_lines[i++]; e.richHtml = null; } });
            this.pushHistory();
            this.renderAllPanes();
            this.schedulePersist();
          }
          window.ORBIT_STUDIO.updateToast(tid, 'Slide translated to Hindi!', 'success');
        });
      };

      // View
      $('p-toggle-notes').onclick = () => {
        this.showNotes = !this.showNotes;
        $('p-notes-bar').classList.toggle('hidden', !this.showNotes);
        $('p-toggle-notes').classList.toggle('active', this.showNotes);
        this.renderStage();
      };
      $('p-move-up').onclick = () => {
        if (this.activeIdx <= 0) return;
        const [s] = this.slides.splice(this.activeIdx, 1);
        this.slides.splice(this.activeIdx - 1, 0, s);
        this.activeIdx -= 1;
        this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
      };
      $('p-move-dn').onclick = () => {
        if (this.activeIdx >= this.slides.length - 1) return;
        const [s] = this.slides.splice(this.activeIdx, 1);
        this.slides.splice(this.activeIdx + 1, 0, s);
        this.activeIdx += 1;
        this.pushHistory(); this.renderAllPanes(); this.schedulePersist();
      };

      $('p-notes-input').oninput = (e) => {
        this.activeSlide().notes = e.target.value;
        this.schedulePersist();
      };

      $('p-present').onclick = () => this.openPresenter();
      $('p-exp-pptx').onclick = () => this.exportAs('pptx');
      $('p-exp-pdf').onclick = () => this.exportAs('pdf');
      if ($('p-zoom-out')) $('p-zoom-out').onclick = () => this.setZoom((this.zoom || 100) - 10);
      if ($('p-zoom-in')) $('p-zoom-in').onclick = () => this.setZoom((this.zoom || 100) + 10);
      if ($('p-zoom-fit')) $('p-zoom-fit').onclick = () => this.setZoom(100);
      window.addEventListener('resize', () => {
        if (window.OrbitOfficeRouter?.activeCategory === 'slides') this.renderStage();
      });
    },
  };

  window.OrbitSlidesStudio = SlidesStudio;
})();
