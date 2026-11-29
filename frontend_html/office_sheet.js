(() => {
  const $ = (id) => document.getElementById(id);

  function colToLetter(c) {
    let s = '';
    let n = c;
    while (n > 0) {
      const m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function parseRef(ref) {
    const m = String(ref).toUpperCase().match(/^([A-Z]+)(\d+)$/);
    if (!m) return null;
    let c = 0;
    for (let i = 0; i < m[1].length; i++) c = c * 26 + (m[1].charCodeAt(i) - 64);
    return { r: parseInt(m[2], 10), c };
  }

  function expandRange(a, b) {
    const p1 = parseRef(a);
    const p2 = parseRef(b);
    if (!p1 || !p2) return [];
    const r1 = Math.min(p1.r, p2.r), r2 = Math.max(p1.r, p2.r);
    const c1 = Math.min(p1.c, p2.c), c2 = Math.max(p1.c, p2.c);
    const refs = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) refs.push(`${colToLetter(c)}${r}`);
    }
    return refs;
  }

  // =====================================================================
  // BUILT-IN EXCEL FORMULA ENGINE
  // =====================================================================
  function evalSheetCell(sheet, ref, visited = new Set()) {
    if (visited.has(ref)) return '#CYCLE!';
    const cell = sheet.cells[ref];
    if (!cell || cell.v === undefined || cell.v === null) return '';
    const raw = cell.v;
    if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;

    const nextVisited = new Set(visited);
    nextVisited.add(ref);
    try {
      const res = evalFormulaExpr(raw.slice(1).trim(), sheet, nextVisited);
      cell.cv = res;
      return res;
    } catch {
      cell.cv = '#ERR!';
      return '#ERR!';
    }
  }

  function toNum(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = parseFloat(String(v).replace(/[,$₹%]/g, ''));
    return Number.isFinite(n) ? n : 0;
  }

  function getRangeValues(argStr, sheet, visited) {
    const parts = splitArgs(argStr);
    const vals = [];
    for (const p of parts) {
      const t = p.trim();
      const rm = t.match(/^([A-Z]+\d+):([A-Z]+\d+)$/i);
      if (rm) {
        for (const r of expandRange(rm[1], rm[2])) {
          vals.push(evalSheetCell(sheet, r, visited));
        }
      } else if (/^[A-Z]+\d+$/i.test(t)) {
        vals.push(evalSheetCell(sheet, t.toUpperCase(), visited));
      } else {
        vals.push(evalFormulaExpr(t, sheet, visited));
      }
    }
    return vals;
  }

  function splitArgs(s) {
    const args = [];
    let cur = '';
    let depth = 0;
    let inQ = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') inQ = !inQ;
      if (!inQ) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === ',' && depth === 0) {
          args.push(cur);
          cur = '';
          continue;
        }
      }
      cur += ch;
    }
    if (cur.trim() !== '') args.push(cur);
    return args;
  }

  function evalFormulaExpr(expr, sheet, visited) {
    // Handle top-level function calls recursively from innermost
    let work = expr;
    const fnRegex = /\b([A-Z][A-Z0-9_]*)\(([^()]*)\)/i;
    let safety = 0;
    while (fnRegex.test(work) && safety++ < 40) {
      work = work.replace(fnRegex, (_, fnName, inner) => {
        const fn = fnName.toUpperCase();
        const args = splitArgs(inner);
        let out = 0;

        if (fn === 'SUM') {
          out = getRangeValues(inner, sheet, visited).reduce((a, b) => a + (typeof b === 'number' || /^\s*-?\d+(\.\d+)?\s*$/.test(String(b)) ? toNum(b) : 0), 0);
        } else if (fn === 'AVERAGE' || fn === 'AVG') {
          const nums = getRangeValues(inner, sheet, visited).filter((v) => v !== '' && !Number.isNaN(Number(v))).map(toNum);
          out = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
        } else if (fn === 'COUNT') {
          out = getRangeValues(inner, sheet, visited).filter((v) => v !== '' && !Number.isNaN(Number(v))).length;
        } else if (fn === 'COUNTA') {
          out = getRangeValues(inner, sheet, visited).filter((v) => String(v).trim() !== '').length;
        } else if (fn === 'MIN') {
          const nums = getRangeValues(inner, sheet, visited).filter((v) => v !== '' && !Number.isNaN(Number(v))).map(toNum);
          out = nums.length ? Math.min(...nums) : 0;
        } else if (fn === 'MAX') {
          const nums = getRangeValues(inner, sheet, visited).filter((v) => v !== '' && !Number.isNaN(Number(v))).map(toNum);
          out = nums.length ? Math.max(...nums) : 0;
        } else if (fn === 'ROUND') {
          const n = toNum(evalFormulaExpr(args[0] || '0', sheet, visited));
          const d = toNum(evalFormulaExpr(args[1] || '0', sheet, visited));
          const f = Math.pow(10, d);
          out = Math.round(n * f) / f;
        } else if (fn === 'ABS') {
          out = Math.abs(toNum(evalFormulaExpr(args[0] || '0', sheet, visited)));
        } else if (fn === 'SQRT') {
          out = Math.sqrt(toNum(evalFormulaExpr(args[0] || '0', sheet, visited)));
        } else if (fn === 'POWER') {
          out = Math.pow(toNum(evalFormulaExpr(args[0] || '0', sheet, visited)), toNum(evalFormulaExpr(args[1] || '1', sheet, visited)));
        } else if (fn === 'MOD') {
          out = toNum(evalFormulaExpr(args[0] || '0', sheet, visited)) % toNum(evalFormulaExpr(args[1] || '1', sheet, visited));
        } else if (fn === 'IF') {
          const cond = evalFormulaExpr(args[0] || 'false', sheet, visited);
          const truthy = Boolean(cond) && cond !== 'FALSE' && cond !== 0 && cond !== '';
          return JSON.stringify(evalFormulaExpr(truthy ? (args[1] || '""') : (args[2] || '""'), sheet, visited));
        } else if (fn === 'CONCAT' || fn === 'CONCATENATE') {
          return JSON.stringify(getRangeValues(inner, sheet, visited).map((v) => String(v ?? '')).join(''));
        } else if (fn === 'UPPER') {
          return JSON.stringify(String(evalFormulaExpr(args[0] || '""', sheet, visited)).toUpperCase());
        } else if (fn === 'LOWER') {
          return JSON.stringify(String(evalFormulaExpr(args[0] || '""', sheet, visited)).toLowerCase());
        } else if (fn === 'TRIM') {
          return JSON.stringify(String(evalFormulaExpr(args[0] || '""', sheet, visited)).trim());
        } else if (fn === 'LEN') {
          out = String(evalFormulaExpr(args[0] || '""', sheet, visited)).length;
        } else if (fn === 'TODAY') {
          return JSON.stringify(new Date().toISOString().slice(0, 10));
        } else if (fn === 'NOW') {
          return JSON.stringify(new Date().toLocaleString());
        }
        return typeof out === 'string' ? JSON.stringify(out) : String(out);
      });
    }

    // Replace cell references outside quotes
    work = work.replace(/\b([A-Z]+\d+)\b/gi, (m) => {
      const val = evalSheetCell(sheet, m.toUpperCase(), visited);
      if (val === '') return '0';
      if (typeof val === 'number') return String(val);
      if (!Number.isNaN(Number(val)) && String(val).trim() !== '') return String(Number(val));
      return JSON.stringify(String(val));
    });

    // Safe JS arithmetic / comparison evaluation (strictly sandboxed against arbitrary code)
    const jsExpr = work.replace(/\^/g, '**').replace(/([^<>!=])=([^=])/g, '$1===$2').replace(/<>/g, '!==');
    const stripped = jsExpr.replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g, '0').replace(/\b(true|false)\b/gi, '0');
    if (!/^[0-9eE+\-*/%().<>=!&|?\s:]+$/.test(stripped)) {
      return '#BLOCKED!';
    }
    // eslint-disable-next-line no-new-func
    const result = Function(`"use strict"; return (${jsExpr});`)();
    if (typeof result === 'number' && !Number.isFinite(result)) return '#DIV/0!';
    return result;
  }

  function formatCellDisplay(rawVal, numFmt) {
    if (rawVal === undefined || rawVal === null || rawVal === '') return '';
    if (!numFmt || numFmt === 'General') return String(rawVal);
    const n = Number(rawVal);
    if (Number.isNaN(n)) return String(rawVal);
    if (numFmt.includes('%')) return `${(n * 100).toFixed(1)}%`;
    if (numFmt.includes('₹')) return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (numFmt.includes('$')) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (numFmt === '0.00') return n.toFixed(2);
    return String(rawVal);
  }

  // =====================================================================
  // ORBIT SHEET STUDIO
  // =====================================================================
  const SheetStudio = {
    docId: null,
    filename: 'Workbook.xlsx',
    sheets: [],
    activeSheetIdx: 0,
    selStart: { r: 1, c: 1 },
    selEnd: { r: 1, c: 1 },
    editingRef: null,
    showGridlines: true,
    zoom: 100,
    undoStack: [],
    redoStack: [],
    _saveTimer: null,

    async createBlank() {
      await this.open({
        filename: 'Untitled Workbook.xlsx',
        sheets: [
          {
            name: 'Sheet1',
            rows: 50,
            cols: 18,
            cells: {
              A1: { v: 'Item', s: { bold: true, bg: '#1E293B', color: '#F8FAFC' } },
              B1: { v: 'Qty', s: { bold: true, bg: '#1E293B', color: '#F8FAFC', align: 'right' } },
              C1: { v: 'Unit Price', s: { bold: true, bg: '#1E293B', color: '#F8FAFC', align: 'right' } },
              D1: { v: 'Total', s: { bold: true, bg: '#1E293B', color: '#F8FAFC', align: 'right' } },
              A2: { v: 'Cloud License' },
              B2: { v: 5, s: { align: 'right' } },
              C2: { v: 120, s: { align: 'right', numFmt: '$#,##0.00' } },
              D2: { v: '=B2*C2', s: { align: 'right', numFmt: '$#,##0.00', bold: true } },
              A3: { v: 'Support Pack' },
              B3: { v: 2, s: { align: 'right' } },
              C3: { v: 250, s: { align: 'right', numFmt: '$#,##0.00' } },
              D3: { v: '=B3*C3', s: { align: 'right', numFmt: '$#,##0.00', bold: true } },
              A4: { v: 'Grand Total', s: { bold: true } },
              D4: { v: '=SUM(D2:D3)', s: { bold: true, align: 'right', numFmt: '$#,##0.00', bg: '#ECFCCB', color: '#1A2E05' } },
            },
            colWidths: { A: 160, B: 90, C: 120, D: 130 },
            rowHeights: {},
            merges: [],
            frozenRows: 1,
            frozenCols: 0,
          },
        ],
      });
    },

    async open(data) {
      this.docId = crypto.randomUUID ? crypto.randomUUID() : `sheet_${Date.now()}`;
      this.filename = data.filename || 'Workbook.xlsx';
      this.sheets = data.sheets || [];
      this.fontsUsed = data.fontsUsed || [];
      this.activeSheetIdx = 0;
      this.selStart = { r: 1, c: 1 };
      this.selEnd = { r: 1, c: 1 };
      this.editingRef = null;
      this.undoStack = [JSON.stringify(this.sheets)];
      this.redoStack = [];
      this.recalcActiveSheet();
      await this.persist();
      this.render();
    },

    async openFromVault(rec) {
      this.docId = rec.id;
      this.filename = rec.filename || 'Workbook.xlsx';
      this.sheets = rec.sheets || [];
      this.activeSheetIdx = 0;
      this.selStart = { r: 1, c: 1 };
      this.selEnd = { r: 1, c: 1 };
      this.editingRef = null;
      this.undoStack = [JSON.stringify(this.sheets)];
      this.redoStack = [];
      this.recalcActiveSheet();
      this.render();
    },

    activeSheet() {
      return this.sheets[this.activeSheetIdx] || this.sheets[0];
    },

    recalcActiveSheet() {
      const sh = this.activeSheet();
      if (!sh) return;
      for (const ref of Object.keys(sh.cells || {})) {
        if (typeof sh.cells[ref]?.v === 'string' && sh.cells[ref].v.startsWith('=')) {
          evalSheetCell(sh, ref);
        }
      }
    },

    pushHistory() {
      const snap = JSON.stringify(this.sheets);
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
      this.sheets = JSON.parse(this.undoStack[this.undoStack.length - 1]);
      this.renderGrid();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    redo() {
      if (!this.redoStack.length) return;
      const next = this.redoStack.pop();
      this.undoStack.push(next);
      this.sheets = JSON.parse(next);
      this.renderGrid();
      this.schedulePersist();
      window.OrbitOfficeRouter?.syncHistoryUI(this.undoStack.length > 1, this.redoStack.length > 0);
    },

    async persist() {
      if (!this.docId) return;
      await window.ORBIT_STUDIO.Vault.saveDoc({
        id: this.docId,
        category: 'sheet',
        filename: this.filename,
        sheets: this.sheets,
        sheetCount: this.sheets.length,
        pageCount: this.sheets.length,
        fileSize: new Blob([JSON.stringify(this.sheets)]).size,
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

    getSelectedRefs() {
      const r1 = Math.min(this.selStart.r, this.selEnd.r);
      const r2 = Math.max(this.selStart.r, this.selEnd.r);
      const c1 = Math.min(this.selStart.c, this.selEnd.c);
      const c2 = Math.max(this.selStart.c, this.selEnd.c);
      const refs = [];
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) refs.push(`${colToLetter(c)}${r}`);
      }
      return refs;
    },

    render() {
      const root = $('sheet-studio-view');
      root.innerHTML = `
        <div class="office-ribbon">
          <div class="ribbon-tabs">
            <button class="rib-tab active" data-stab="home">Home</button>
            <button class="rib-tab" data-stab="insert">Insert &amp; Charts</button>
            <button class="rib-tab" data-stab="data">Data</button>
            <button class="rib-tab" data-stab="view">View</button>
            <div class="ribbon-spacer"></div>
            <div class="rib-export-pills">
              <button class="rib-btn lime" id="s-exp-xlsx"><i data-lucide="download"></i><span>.XLSX</span></button>
              <button class="rib-btn cobalt" id="s-exp-csv"><span>.CSV</span></button>
              <button class="rib-btn" id="s-exp-pdf"><span>.PDF</span></button>
              <button class="rib-btn" id="s-exp-json"><span>.JSON</span></button>
            </div>
          </div>

          <div class="ribbon-row" id="stab-home">
            <div class="ribbon-group">
              <select id="s-font-family" class="rib-select sm" title="Font">
                <option value="Calibri">Calibri</option>
                <option value="Inter">Inter</option>
                <option value="Arial">Arial</option>
                <option value="JetBrains Mono">Mono</option>
              </select>
              <select id="s-font-size" class="rib-select xs" title="Size">
                <option value="10">10</option>
                <option value="11" selected>11</option>
                <option value="12">12</option>
                <option value="14">14</option>
                <option value="18">18</option>
              </select>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-icon" id="s-bold" title="Bold"><i data-lucide="bold"></i></button>
              <button class="rib-icon" id="s-italic" title="Italic"><i data-lucide="italic"></i></button>
              <button class="rib-icon" id="s-underline" title="Underline"><i data-lucide="underline"></i></button>
              <label class="rib-color" title="Text Color"><span>A</span><input type="color" id="s-color" value="#F3F6FC" /></label>
              <label class="rib-color" title="Cell Fill"><i data-lucide="paint-bucket"></i><input type="color" id="s-bg" value="#1558C9" /></label>
              <button class="rib-icon" id="s-border-all" title="Toggle All Borders"><i data-lucide="grid-2x2"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <button class="rib-icon" data-salign="left" title="Align Left"><i data-lucide="align-left"></i></button>
              <button class="rib-icon" data-salign="center" title="Align Center"><i data-lucide="align-center"></i></button>
              <button class="rib-icon" data-salign="right" title="Align Right"><i data-lucide="align-right"></i></button>
              <button class="rib-icon" id="s-wrap" title="Wrap Text"><i data-lucide="wrap-text"></i></button>
            </div>
            <span class="rib-sep"></span>
            <div class="ribbon-group">
              <select id="s-numfmt" class="rib-select sm" title="Number Format">
                <option value="General">General</option>
                <option value="0.00">Number (0.00)</option>
                <option value="₹#,##0.00">Currency (₹)</option>
                <option value="$#,##0.00">Currency ($)</option>
                <option value="0.0%">Percent (%)</option>
              </select>
              <button class="rib-btn lime" id="s-autosum" title="AutoSum (Σ)"><span>Σ AutoSum</span></button>
            </div>
          </div>

          <div class="ribbon-row hidden" id="stab-insert">
            <div class="ribbon-group">
              <button class="rib-btn" id="s-ins-row"><i data-lucide="between-horizontal-start"></i><span>+ Row</span></button>
              <button class="rib-btn" id="s-ins-col"><i data-lucide="between-vertical-start"></i><span>+ Column</span></button>
              <button class="rib-btn" id="s-del-row"><i data-lucide="trash-2"></i><span>Del Row</span></button>
              <span class="rib-sep"></span>
              <button class="rib-btn cobalt" id="s-chart-bar"><i data-lucide="bar-chart-3"></i><span>Bar Chart from Selection</span></button>
              <button class="rib-btn cobalt" id="s-chart-line"><i data-lucide="line-chart"></i><span>Line Chart</span></button>
            </div>
          </div>

          <div class="ribbon-row hidden" id="stab-data">
            <div class="ribbon-group">
              <button class="rib-btn" id="s-sort-asc"><i data-lucide="arrow-up-a-z"></i><span>Sort A→Z</span></button>
              <button class="rib-btn" id="s-sort-desc"><i data-lucide="arrow-down-z-a"></i><span>Sort Z→A</span></button>
              <button class="rib-btn" id="s-freeze-row"><i data-lucide="snowflake"></i><span>Freeze Top Row</span></button>
              <button class="rib-btn" id="s-clear-fmt"><i data-lucide="eraser"></i><span>Clear Style</span></button>
            </div>
          </div>

          <div class="ribbon-row hidden" id="stab-view">
            <div class="ribbon-group">
              <button class="rib-btn active" id="s-toggle-grid"><i data-lucide="grid"></i><span>Gridlines</span></button>
            </div>
          </div>
        </div>

        <!-- EXCEL FORMULA BAR -->
        <div class="sheet-formula-bar">
          <div id="s-name-box" class="sheet-name-box tabular-nums">A1</div>
          <div class="sheet-fx-badge">fx</div>
          <input id="s-formula-input" type="text" class="sheet-formula-input" placeholder="Enter value or formula (e.g. =SUM(A1:A10), =AVERAGE(B1:B5), =IF(A1>10,&quot;Yes&quot;,&quot;No&quot;))" />
        </div>

        <!-- GRID CONTAINER -->
        <div id="sheet-grid-wrap" class="sheet-grid-wrap"></div>

        <!-- BOTTOM SHEET TABS + LIVE STATS + ZOOM -->
        <footer class="office-statusbar">
          <div class="sheet-tabs-bar" id="sheet-tabs-bar"></div>
          <div class="status-right tabular-nums" style="display:flex;align-items:center;gap:8px;">
            <span id="sheet-live-stats">READY</span>
            <span class="divider-v"></span>
            <button id="s-zoom-out" class="icon-btn-sm" title="Zoom Out"><i data-lucide="zoom-out"></i></button>
            <span id="s-zoom-val" style="min-width:38px;text-align:center;">100%</span>
            <button id="s-zoom-in" class="icon-btn-sm" title="Zoom In"><i data-lucide="zoom-in"></i></button>
          </div>
        </footer>

        <!-- CHART PREVIEW OVERLAY -->
        <div id="s-chart-modal" class="modal-overlay hidden">
          <div class="modal-card">
            <div class="modal-header-bar">
              <div class="modal-title-group">
                <div class="feat-icon cobalt"><i data-lucide="bar-chart-3"></i></div>
                <div><h3 id="s-chart-title">Chart Preview</h3><p>Generated from selected range</p></div>
              </div>
              <button class="icon-btn-sm" id="s-chart-close"><i data-lucide="x"></i></button>
            </div>
            <div class="modal-body">
              <canvas id="s-chart-canvas" width="520" height="300" style="width:100%;background:#0C1018;border-radius:10px;border:1px solid rgba(255,255,255,0.08);"></canvas>
            </div>
          </div>
        </div>
      `;

      window.OrbitOfficeRouter.activateStudio('sheet', this.filename, {
        undo: () => this.undo(),
        redo: () => this.redo(),
        getHistoryState: () => ({ canUndo: this.undoStack.length > 1, canRedo: this.redoStack.length > 0 }),
        rename: (newName) => { this.filename = newName; this.schedulePersist(); },
        exportDoc: () => this.exportAs('xlsx'),
        getTextForAI: () => this.getSheetSummaryText(),
        zoomBy: (d) => this.setZoom((this.zoom || 100) + d),
        resetZoom: () => this.setZoom(100),
      });

      if (window.OrbitFontManager) {
        window.OrbitFontManager.ensureFontsLoaded(this.fontsUsed || []);
        window.OrbitFontManager.populateFontSelect($('s-font-family'), this.fontsUsed || []);
      }
      this.renderGrid();
      this.renderSheetTabs();
      this.bindEvents();
      window.ORBIT_STUDIO.refreshIcons();
    },

    getSheetSummaryText() {
      const sh = this.activeSheet();
      if (!sh) return '';
      return Object.entries(sh.cells || {})
        .slice(0, 200)
        .map(([k, v]) => `${k}: ${v.cv ?? v.v ?? ''}`)
        .join('\n');
    },

    renderSheetTabs() {
      const bar = $('sheet-tabs-bar');
      if (!bar) return;
      bar.innerHTML =
        this.sheets
          .map(
            (sh, idx) =>
              `<button class="sheet-tab-btn ${idx === this.activeSheetIdx ? 'active' : ''}" data-shidx="${idx}">${sh.name}</button>`
          )
          .join('') +
        `<button class="sheet-tab-add" id="s-add-sheet" title="Add Sheet"><i data-lucide="plus"></i></button>`;

      bar.querySelectorAll('.sheet-tab-btn').forEach((btn) => {
        btn.onclick = () => {
          this.activeSheetIdx = Number(btn.dataset.shidx);
          this.recalcActiveSheet();
          this.renderGrid();
          this.renderSheetTabs();
        };
        btn.ondblclick = async () => {
          const idx = Number(btn.dataset.shidx);
          const next = await window.ORBIT_STUDIO.showPrompt({
            title: 'Rename Sheet',
            defaultValue: this.sheets[idx].name,
            confirmText: 'Save',
          });
          if (next && next.trim()) {
            this.sheets[idx].name = next.trim().slice(0, 31);
            this.renderSheetTabs();
            this.schedulePersist();
          }
        };
      });

      if ($('s-add-sheet')) {
        $('s-add-sheet').onclick = () => {
          const n = this.sheets.length + 1;
          this.sheets.push({ name: `Sheet${n}`, rows: 50, cols: 18, cells: {}, colWidths: {}, rowHeights: {}, merges: [], frozenRows: 0, frozenCols: 0 });
          this.activeSheetIdx = this.sheets.length - 1;
          this.pushHistory();
          this.renderGrid();
          this.renderSheetTabs();
          this.schedulePersist();
        };
      }
      window.ORBIT_STUDIO.refreshIcons();
    },

    setZoom(val) {
      this.zoom = Math.min(200, Math.max(50, Math.round(val)));
      const tbl = document.querySelector('#sheet-grid-wrap .excel-table');
      if (tbl) tbl.style.zoom = String(this.zoom / 100);
      if ($('s-zoom-val')) $('s-zoom-val').textContent = `${this.zoom}%`;
    },

    renderGrid() {
      const wrap = $('sheet-grid-wrap');
      const sh = this.activeSheet();
      if (!wrap || !sh) return;
      const rows = sh.rows || 50;
      const cols = sh.cols || 18;

      let html = `<table class="excel-table ${this.showGridlines ? '' : 'no-grid'}"><thead><tr><th class="corner-th"></th>`;
      for (let c = 1; c <= cols; c++) {
        const letter = colToLetter(c);
        const w = (sh.colWidths && sh.colWidths[letter]) || 104;
        html += `<th style="width:${w}px;min-width:${w}px;" data-col="${c}">${letter}<span class="col-resizer" data-rescol="${letter}"></span></th>`;
      }
      html += '</tr></thead><tbody>';

      for (let r = 1; r <= rows; r++) {
        const freezeCls = sh.frozenRows && r <= sh.frozenRows ? 'frozen-row' : '';
        html += `<tr class="${freezeCls}"><td class="row-th">${r}</td>`;
        for (let c = 1; c <= cols; c++) {
          const ref = `${colToLetter(c)}${r}`;
          const cd = sh.cells[ref];
          const st = cd?.s || {};
          const raw = cd?.v ?? '';
          const dispVal = typeof raw === 'string' && raw.startsWith('=') ? evalSheetCell(sh, ref) : raw;
          const shown = formatCellDisplay(dispVal, st.numFmt);
          const css = [];
          if (st.bold) css.push('font-weight:700');
          if (st.italic) css.push('font-style:italic');
          if (st.underline) css.push('text-decoration:underline');
          if (st.fontSize) css.push(`font-size:${st.fontSize}px`);
          if (st.fontFamily) css.push(`font-family:${st.fontFamily}, sans-serif`);
          if (st.color) css.push(`color:${st.color}`);
          if (st.bg) css.push(`background:${st.bg}`);
          if (st.align) css.push(`text-align:${st.align}`);
          if (st.wrap) css.push('white-space:normal');
          if (st.border === 'all') css.push('border:1px solid #64748B');

          html += `<td class="xcell" data-ref="${ref}" data-r="${r}" data-c="${c}" style="${css.join(';')}">${String(shown).replace(/</g, '&lt;')}</td>`;
        }
        html += '</tr>';
      }
      html += '</tbody></table>';
      wrap.innerHTML = html;
      const tbl = wrap.querySelector('.excel-table');
      if (tbl && this.zoom && this.zoom !== 100) tbl.style.zoom = String(this.zoom / 100);
      this.updateSelectionUI();
    },

    updateSelectionUI() {
      const sh = this.activeSheet();
      if (!sh) return;
      const r1 = Math.min(this.selStart.r, this.selEnd.r);
      const r2 = Math.max(this.selStart.r, this.selEnd.r);
      const c1 = Math.min(this.selStart.c, this.selEnd.c);
      const c2 = Math.max(this.selStart.c, this.selEnd.c);

      document.querySelectorAll('#sheet-grid-wrap td.xcell.selected, #sheet-grid-wrap td.xcell.active-cell').forEach((el) => {
        el.classList.remove('selected', 'active-cell');
      });

      const activeRef = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
      const refs = this.getSelectedRefs();
      const nums = [];
      for (const ref of refs) {
        const td = document.querySelector(`#sheet-grid-wrap td[data-ref="${ref}"]`);
        if (td) {
          td.classList.add('selected');
          if (ref === activeRef) td.classList.add('active-cell');
        }
        const cd = sh.cells[ref];
        if (cd && cd.v !== undefined && cd.v !== '') {
          const val = cd.cv !== undefined ? cd.cv : cd.v;
          if (!Number.isNaN(Number(val))) nums.push(Number(val));
        }
      }

      $('s-name-box').textContent = refs.length > 1 ? `${colToLetter(c1)}${r1}:${colToLetter(c2)}${r2}` : activeRef;
      const activeCell = sh.cells[activeRef];
      $('s-formula-input').value = activeCell?.v !== undefined ? String(activeCell.v) : '';

      if (nums.length > 1) {
        const sum = nums.reduce((a, b) => a + b, 0);
        const avg = sum / nums.length;
        $('sheet-live-stats').textContent = `COUNT: ${nums.length}  •  SUM: ${sum.toFixed(2)}  •  AVG: ${avg.toFixed(2)}  •  MIN: ${Math.min(...nums)}  •  MAX: ${Math.max(...nums)}`;
      } else {
        $('sheet-live-stats').textContent = `CELL ${activeRef}  •  ${sh.name}`;
      }
    },

    setCellValue(ref, rawStr) {
      const sh = this.activeSheet();
      if (!sh.cells[ref]) sh.cells[ref] = {};
      if (rawStr === '') {
        delete sh.cells[ref].v;
        delete sh.cells[ref].cv;
      } else if (!rawStr.startsWith('=') && /^-?\d+(\.\d+)?$/.test(rawStr.trim())) {
        sh.cells[ref].v = Number(rawStr.trim());
      } else {
        sh.cells[ref].v = rawStr;
      }
      this.recalcActiveSheet();
      this.pushHistory();
      this.renderGrid();
      this.schedulePersist();
    },

    applyStyleToSelection(patch) {
      const sh = this.activeSheet();
      for (const ref of this.getSelectedRefs()) {
        if (!sh.cells[ref]) sh.cells[ref] = {};
        if (!sh.cells[ref].s) sh.cells[ref].s = {};
        Object.assign(sh.cells[ref].s, patch);
      }
      this.pushHistory();
      this.renderGrid();
      this.schedulePersist();
    },

    startInlineEdit(ref) {
      const td = document.querySelector(`#sheet-grid-wrap td[data-ref="${ref}"]`);
      if (!td || this.editingRef === ref) return;
      this.editingRef = ref;
      const sh = this.activeSheet();
      const raw = sh.cells[ref]?.v ?? '';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'cell-inline-input';
      inp.value = String(raw);
      td.innerHTML = '';
      td.appendChild(inp);
      inp.focus();
      inp.select();

      const commit = (moveDown = false) => {
        if (this.editingRef !== ref) return;
        this.editingRef = null;
        this.setCellValue(ref, inp.value);
        if (moveDown) {
          this.selStart.r = Math.min(sh.rows || 50, this.selStart.r + 1);
          this.selEnd = { ...this.selStart };
          this.updateSelectionUI();
        }
      };

      inp.onblur = () => commit(false);
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(true); }
        else if (e.key === 'Escape') { this.editingRef = null; this.renderGrid(); }
      };
    },

    openChart(kind = 'bar') {
      const sh = this.activeSheet();
      const refs = this.getSelectedRefs();
      const labels = [];
      const values = [];
      refs.forEach((ref, i) => {
        const cd = sh.cells[ref];
        const v = cd?.cv ?? cd?.v;
        if (v !== undefined && v !== '' && !Number.isNaN(Number(v))) {
          labels.push(ref);
          values.push(Number(v));
        }
      });
      if (!values.length) {
        return window.ORBIT_STUDIO.showToast('Select numeric cells first to generate a chart', 'error');
      }
      $('s-chart-title').textContent = kind === 'line' ? 'Line Chart' : 'Bar Chart';
      $('s-chart-modal').classList.remove('hidden');
      const canvas = $('s-chart-canvas');
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const pad = 42;
      const w = canvas.width - pad * 2;
      const h = canvas.height - pad * 2;
      const maxV = Math.max(...values, 1);

      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.beginPath();
      ctx.moveTo(pad, pad);
      ctx.lineTo(pad, pad + h);
      ctx.lineTo(pad + w, pad + h);
      ctx.stroke();

      if (kind === 'bar') {
        const bw = Math.max(12, (w / values.length) * 0.65);
        const gap = w / values.length;
        values.forEach((val, idx) => {
          const bh = (val / maxV) * (h - 10);
          const x = pad + idx * gap + (gap - bw) / 2;
          const y = pad + h - bh;
          ctx.fillStyle = idx % 2 === 0 ? '#1558C9' : '#D4FF24';
          ctx.fillRect(x, y, bw, bh);
          ctx.fillStyle = '#9AA5BC';
          ctx.font = '10px Inter';
          ctx.fillText(labels[idx], x, pad + h + 14);
        });
      } else {
        ctx.strokeStyle = '#D4FF24';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        values.forEach((val, idx) => {
          const x = pad + (values.length === 1 ? w / 2 : (idx / (values.length - 1)) * w);
          const y = pad + h - (val / maxV) * (h - 10);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
    },

    async exportAs(fmt) {
      const S = window.ORBIT_STUDIO;
      await S.runLockedTask(null, 'Exporting...', `Generating ${fmt.toUpperCase()}...`, async (tid) => {
        const res = await fetch('/api/office/sheet/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: this.filename,
            sheets: this.sheets,
            format: fmt,
            activeIndex: this.activeSheetIdx,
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
      // Ribbon Tabs
      document.querySelectorAll('#sheet-studio-view .rib-tab').forEach((tab) => {
        tab.onclick = () => {
          document.querySelectorAll('#sheet-studio-view .rib-tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          ['home', 'insert', 'data', 'view'].forEach((k) => {
            const pane = $(`stab-${k}`);
            if (pane) pane.classList.toggle('hidden', k !== tab.dataset.stab);
          });
        };
      });

      // Grid mouse selection & double-click edit
      const wrap = $('sheet-grid-wrap');
      wrap.onmousedown = (e) => {
        const td = e.target.closest('td.xcell');
        if (!td) return;
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        if (e.shiftKey) {
          this.selEnd = { r, c };
        } else {
          this.selStart = { r, c };
          this.selEnd = { r, c };
        }
        this.updateSelectionUI();
      };
      wrap.ondblclick = (e) => {
        const td = e.target.closest('td.xcell');
        if (td) this.startInlineEdit(td.dataset.ref);
      };

      // Formula bar commit
      $('s-formula-input').onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const activeRef = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
          this.setCellValue(activeRef, $('s-formula-input').value);
        }
      };

      // Formatting buttons
      $('s-bold').onclick = () => {
        const ref = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
        const cur = Boolean(this.activeSheet().cells[ref]?.s?.bold);
        this.applyStyleToSelection({ bold: !cur });
      };
      $('s-italic').onclick = () => {
        const ref = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
        const cur = Boolean(this.activeSheet().cells[ref]?.s?.italic);
        this.applyStyleToSelection({ italic: !cur });
      };
      $('s-underline').onclick = () => {
        const ref = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
        const cur = Boolean(this.activeSheet().cells[ref]?.s?.underline);
        this.applyStyleToSelection({ underline: !cur });
      };
      $('s-wrap').onclick = () => {
        const ref = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
        const cur = Boolean(this.activeSheet().cells[ref]?.s?.wrap);
        this.applyStyleToSelection({ wrap: !cur });
      };
      $('s-border-all').onclick = () => {
        const ref = `${colToLetter(this.selStart.c)}${this.selStart.r}`;
        const cur = this.activeSheet().cells[ref]?.s?.border === 'all';
        this.applyStyleToSelection({ border: cur ? null : 'all' });
      };
      $('s-font-family').onchange = (e) => this.applyStyleToSelection({ fontFamily: e.target.value });
      $('s-font-size').onchange = (e) => this.applyStyleToSelection({ fontSize: Number(e.target.value) });
      $('s-color').oninput = (e) => this.applyStyleToSelection({ color: e.target.value });
      $('s-bg').oninput = (e) => this.applyStyleToSelection({ bg: e.target.value });
      $('s-numfmt').onchange = (e) => this.applyStyleToSelection({ numFmt: e.target.value });
      document.querySelectorAll('#sheet-studio-view [data-salign]').forEach((b) => {
        b.onclick = () => this.applyStyleToSelection({ align: b.dataset.salign });
      });

      // AutoSum
      $('s-autosum').onclick = () => {
        const r1 = Math.min(this.selStart.r, this.selEnd.r);
        const r2 = Math.max(this.selStart.r, this.selEnd.r);
        const c = this.selStart.c;
        const colL = colToLetter(c);
        if (r2 > r1) {
          const targetRef = `${colL}${r2 + 1}`;
          this.setCellValue(targetRef, `=SUM(${colL}${r1}:${colL}${r2})`);
        } else if (r1 > 1) {
          const targetRef = `${colL}${r1}`;
          this.setCellValue(targetRef, `=SUM(${colL}1:${colL}${r1 - 1})`);
        }
      };

      // Insert & Data
      $('s-ins-row').onclick = () => { this.activeSheet().rows += 1; this.renderGrid(); this.schedulePersist(); };
      $('s-ins-col').onclick = () => { this.activeSheet().cols += 1; this.renderGrid(); this.schedulePersist(); };
      $('s-del-row').onclick = () => {
        const sh = this.activeSheet();
        const rDel = this.selStart.r;
        const nextCells = {};
        for (const [ref, val] of Object.entries(sh.cells)) {
          const p = parseRef(ref);
          if (!p) continue;
          if (p.r < rDel) nextCells[ref] = val;
          else if (p.r > rDel) nextCells[`${colToLetter(p.c)}${p.r - 1}`] = val;
        }
        sh.cells = nextCells;
        this.pushHistory();
        this.renderGrid();
        this.schedulePersist();
      };
      $('s-chart-bar').onclick = () => this.openChart('bar');
      $('s-chart-line').onclick = () => this.openChart('line');
      $('s-chart-close').onclick = () => $('s-chart-modal').classList.add('hidden');

      $('s-freeze-row').onclick = () => {
        const sh = this.activeSheet();
        sh.frozenRows = sh.frozenRows ? 0 : 1;
        this.renderGrid();
        this.schedulePersist();
      };
      $('s-clear-fmt').onclick = () => this.applyStyleToSelection({ bold: false, italic: false, underline: false, color: null, bg: null, border: null, numFmt: 'General' });

      const sortCol = (asc = true) => {
        const sh = this.activeSheet();
        const c = this.selStart.c;
        const startR = sh.frozenRows ? 2 : 1;
        const rowsData = [];
        for (let r = startR; r <= (sh.rows || 50); r++) {
          const ref = `${colToLetter(c)}${r}`;
          if (sh.cells[ref]?.v !== undefined && sh.cells[ref]?.v !== '') {
            const rowObj = {};
            for (let cc = 1; cc <= (sh.cols || 18); cc++) {
              const cr = `${colToLetter(cc)}${r}`;
              if (sh.cells[cr]) rowObj[cc] = sh.cells[cr];
            }
            rowsData.push({ key: sh.cells[ref].cv ?? sh.cells[ref].v, rowObj });
            for (let cc = 1; cc <= (sh.cols || 18); cc++) delete sh.cells[`${colToLetter(cc)}${r}`];
          }
        }
        rowsData.sort((a, b) => {
          const av = a.key, bv = b.key;
          const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
          return asc ? cmp : -cmp;
        });
        rowsData.forEach((item, idx) => {
          const r = startR + idx;
          for (const [cc, cellObj] of Object.entries(item.rowObj)) {
            sh.cells[`${colToLetter(Number(cc))}${r}`] = cellObj;
          }
        });
        this.pushHistory();
        this.renderGrid();
        this.schedulePersist();
      };
      $('s-sort-asc').onclick = () => sortCol(true);
      $('s-sort-desc').onclick = () => sortCol(false);

      $('s-toggle-grid').onclick = () => {
        this.showGridlines = !this.showGridlines;
        $('s-toggle-grid').classList.toggle('active', this.showGridlines);
        this.renderGrid();
      };

      // Exports
      $('s-exp-xlsx').onclick = () => this.exportAs('xlsx');
      $('s-exp-csv').onclick = () => this.exportAs('csv');
      $('s-exp-pdf').onclick = () => this.exportAs('pdf');
      $('s-exp-json').onclick = () => this.exportAs('json');
      if ($('s-zoom-out')) $('s-zoom-out').onclick = () => this.setZoom((this.zoom || 100) - 10);
      if ($('s-zoom-in')) $('s-zoom-in').onclick = () => this.setZoom((this.zoom || 100) + 10);

      // Excel-style keyboard navigation & direct typing
      if (!this._kbdBound) {
        this._kbdBound = true;
        window.addEventListener('keydown', (e) => {
          if (window.OrbitOfficeRouter?.activeCategory !== 'sheet') return;
          if (this.editingRef) return;
          const tag = (e.target.tagName || '').toLowerCase();
          if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
          const sh = this.activeSheet();
          if (!sh) return;
          const maxR = sh.rows || 50;
          const maxC = sh.cols || 18;
          const activeRef = `${colToLetter(this.selStart.c)}${this.selStart.r}`;

          if (e.key === 'ArrowDown') { e.preventDefault(); this.selStart.r = Math.min(maxR, this.selStart.r + 1); this.selEnd = { ...this.selStart }; this.updateSelectionUI(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); this.selStart.r = Math.max(1, this.selStart.r - 1); this.selEnd = { ...this.selStart }; this.updateSelectionUI(); }
          else if (e.key === 'ArrowRight' || e.key === 'Tab') { e.preventDefault(); this.selStart.c = Math.min(maxC, this.selStart.c + 1); this.selEnd = { ...this.selStart }; this.updateSelectionUI(); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); this.selStart.c = Math.max(1, this.selStart.c - 1); this.selEnd = { ...this.selStart }; this.updateSelectionUI(); }
          else if (e.key === 'F2' || e.key === 'Enter') { e.preventDefault(); this.startInlineEdit(activeRef); }
          else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            for (const ref of this.getSelectedRefs()) {
              if (sh.cells[ref]) { delete sh.cells[ref].v; delete sh.cells[ref].cv; }
            }
            this.recalcActiveSheet(); this.pushHistory(); this.renderGrid(); this.schedulePersist();
          } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            this.startInlineEdit(activeRef);
          }
        });
      }
    },
  };

  window.OrbitSheetStudio = SheetStudio;
})();
