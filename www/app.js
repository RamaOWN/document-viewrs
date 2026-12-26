'use strict';

(() => {
  const MAX_FILE_MB = 80;
  const MAX_TEXT_CHARS = 1000000;
  const ROW_CHUNK = 500;
  const MAX_COLS = 200;
  const MAX_CANVAS_PIXELS = 12000000;
  const ZOOM_MIN = 0.5;
  const ZOOM_MAX = 4;

  const $ = (id) => document.getElementById(id);
  const ui = {
    viewer: $('viewer'), home: $('home'), content: $('content'), error: $('error'),
    errorTitle: $('errorTitle'), errorMessage: $('errorMessage'), loading: $('loading'),
    tabs: $('tabs'), zoomBar: $('zoomBar'), zoomReset: $('btnZoomReset'), pageInfo: $('pageInfo'),
    fileName: $('fileName'), fileInput: $('fileInput'), close: $('btnClose')
  };
  const plugins = window.Capacitor?.Plugins || {};

  let session = 0;       // bertambah setiap buka/tutup, untuk membatalkan proses lama
  let cleanups = [];     // pembersih sumber daya dokumen aktif
  let zoomHandler = null;
  let zoom = 1;
  let pdfjs = null;

  /* ---------- Tema ---------- */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    // DARK = ikon status bar terang untuk latar gelap.
    plugins.SystemBars?.setStyle({ style: theme === 'dark' ? 'DARK' : 'LIGHT' }).catch(() => {});
  }

  function initialTheme() {
    try {
      const saved = localStorage.getItem('theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) { /* penyimpanan tidak tersedia */ }
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  $('btnTheme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem('theme', next); } catch (_) { /* abaikan */ }
  });

  applyTheme(initialTheme());

  /* ---------- Utilitas ---------- */

  class ViewerError extends Error {
    constructor(title, message) {
      super(message);
      this.title = title;
    }
  }

  const corrupt = () => new ViewerError('File tidak bisa dibuka',
    'File tampaknya rusak, tidak lengkap, atau isinya tidak sesuai dengan ekstensinya.');
  const encrypted = () => new ViewerError('File terkunci',
    'File ini dilindungi kata sandi atau terenkripsi. Simpan salinan tanpa kata sandi, lalu buka lagi.');

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result));
      reader.onerror = () => reject(new ViewerError('Gagal membaca file',
        'Aplikasi tidak bisa membaca file ini. Coba salin ke penyimpanan HP lalu buka lagi.'));
      reader.readAsArrayBuffer(file);
    });
  }

  function decodeText(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    if (bytes.subarray(0, 4096).includes(0)) throw corrupt();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (_) {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  }

  const isZip = (b) => b[0] === 0x50 && b[1] === 0x4b;
  const isOle = (b) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

  function setTabs(items, onSelect, active = 0) {
    ui.tabs.replaceChildren();
    ui.tabs.hidden = items.length === 0;
    const select = (index) => {
      [...ui.tabs.children].forEach((b, i) => b.setAttribute('aria-selected', String(i === index)));
      ui.viewer.scrollTo(0, 0);
      onSelect(index);
    };
    items.forEach((label, i) => {
      const button = el('button', { type: 'button', textContent: label });
      button.setAttribute('role', 'tab');
      button.addEventListener('click', () => select(i));
      ui.tabs.append(button);
    });
    if (items.length) select(active);
  }

  /* ---------- Zoom ---------- */

  function enableZoom(handler) {
    zoom = 1;
    zoomHandler = handler;
    ui.zoomBar.hidden = false;
    document.body.classList.add('zoomable');
    ui.zoomReset.textContent = '100%';
  }

  function setZoom(value) {
    if (!zoomHandler) return;
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
    if (next === zoom) return;
    // Pertahankan titik tengah layar saat ukuran berubah.
    const v = ui.viewer;
    const ratio = next / zoom;
    const cx = v.scrollLeft + v.clientWidth / 2;
    const cy = v.scrollTop + v.clientHeight / 2;
    zoom = next;
    ui.zoomReset.textContent = `${Math.round(zoom * 100)}%`;
    zoomHandler();
    v.scrollLeft = cx * ratio - v.clientWidth / 2;
    v.scrollTop = cy * ratio - v.clientHeight / 2;
  }

  $('btnZoomIn').addEventListener('click', () => setZoom(zoom * 1.25));
  $('btnZoomOut').addEventListener('click', () => setZoom(zoom / 1.25));
  ui.zoomReset.addEventListener('click', () => setZoom(1));

  // Cubit dua jari: diterapkan saat jari dilepas.
  let pinchStart = 0;
  let pinchRatio = 1;
  const distance = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

  ui.viewer.addEventListener('touchstart', (e) => {
    if (zoomHandler && e.touches.length === 2) {
      pinchStart = distance(e.touches);
      pinchRatio = 1;
    }
  }, { passive: true });

  ui.viewer.addEventListener('touchmove', (e) => {
    if (pinchStart && e.touches.length === 2) pinchRatio = distance(e.touches) / pinchStart;
  }, { passive: true });

  ui.viewer.addEventListener('touchend', () => {
    if (!pinchStart) return;
    pinchStart = 0;
    setZoom(zoom * pinchRatio);
  }, { passive: true });

  /* ---------- PDF ---------- */

  async function showPdf(bytes, token) {
    if (!pdfjs) {
      pdfjs = await import('./vendor/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';
    }
    if (token !== session) return;

    const vendor = new URL('vendor/', document.baseURI).href;
    const task = pdfjs.getDocument({
      data: bytes,
      cMapUrl: `${vendor}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${vendor}standard_fonts/`,
      wasmUrl: `${vendor}wasm/`,
      iccUrl: `${vendor}iccs/`,
      isEvalSupported: false
    });
    cleanups.push(() => task.destroy().catch(() => {}));

    let pdf;
    let first;
    try {
      pdf = await task.promise;
      first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    } catch (err) {
      if (err?.name === 'PasswordException') throw encrypted();
      throw corrupt();
    }
    if (token !== session) return;

    const container = el('div', { className: 'pdf-pages' });
    const pages = Array.from({ length: pdf.numPages }, (_, i) => ({
      number: i + 1,
      node: el('div', { className: 'pdf-page' }),
      width: first.width,
      height: first.height,
      visible: false,
      scale: 0,
      task: null
    }));
    const byNode = new Map(pages.map((p) => [p.node, p]));
    container.append(...pages.map((p) => p.node));
    ui.content.append(container);

    let fitWidth = ui.viewer.clientWidth - 16;
    const scaleOf = (p) => (fitWidth / p.width) * zoom;

    const resize = (p) => {
      p.node.style.width = `${p.width * scaleOf(p)}px`;
      p.node.style.height = `${p.height * scaleOf(p)}px`;
    };

    // Kanvas yang jauh dari layar dibuang agar PDF tebal tidak menghabiskan memori.
    const release = (p) => {
      p.task?.cancel();
      p.task = null;
      p.scale = 0;
      const canvas = p.node.firstChild;
      if (canvas) {
        canvas.width = canvas.height = 0;
        canvas.remove();
      }
    };

    const render = async (p) => {
      if (!p.visible || p.scale === scaleOf(p)) return;
      p.task?.cancel();
      const wanted = scaleOf(p);
      p.scale = wanted;
      try {
        const page = await pdf.getPage(p.number);
        if (token !== session || p.scale !== wanted) return;
        const base = page.getViewport({ scale: 1 });
        if (base.width !== p.width || base.height !== p.height) {
          p.width = base.width;
          p.height = base.height;
          resize(p);
          p.scale = scaleOf(p);
        }
        const css = page.getViewport({ scale: p.scale });
        const dpr = Math.min(window.devicePixelRatio || 1,
          Math.sqrt(MAX_CANVAS_PIXELS / (css.width * css.height)));
        const viewport = page.getViewport({ scale: p.scale * dpr });
        const canvas = el('canvas', {
          width: Math.floor(viewport.width),
          height: Math.floor(viewport.height)
        });
        p.task = page.render({ canvas, viewport });
        await p.task.promise;
        if (token === session && p.visible) p.node.replaceChildren(canvas);
      } catch (err) {
        if (err?.name === 'RenderingCancelledException' || token !== session) return;
        console.error(err);
        p.node.replaceChildren(el('p', { className: 'notice', textContent: `Halaman ${p.number} gagal dirender.` }));
      }
    };

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const p = byNode.get(entry.target);
        p.visible = entry.isIntersecting;
        if (p.visible) render(p);
        else release(p);
      }
    }, { root: ui.viewer, rootMargin: '100% 100%' });

    const layout = () => {
      pages.forEach(resize);
      pages.filter((p) => p.visible).forEach(render);
    };

    const updatePageInfo = () => {
      const middle = ui.viewer.getBoundingClientRect().top + ui.viewer.clientHeight / 2;
      const current = pages.find((p) => p.node.getBoundingClientRect().bottom >= middle) || pages.at(-1);
      ui.pageInfo.textContent = `${current.number} / ${pdf.numPages}`;
    };

    const onResize = () => {
      fitWidth = ui.viewer.clientWidth - 16;
      layout();
    };

    enableZoom(layout);
    layout();
    pages.forEach((p) => observer.observe(p.node));
    updatePageInfo();

    ui.viewer.addEventListener('scroll', updatePageInfo, { passive: true });
    window.addEventListener('resize', onResize);
    cleanups.push(() => {
      observer.disconnect();
      pages.forEach(release);
      ui.viewer.removeEventListener('scroll', updatePageInfo);
      window.removeEventListener('resize', onResize);
    });
  }

  /* ---------- Word (.docx) ---------- */

  async function showDocx(bytes, token) {
    if (isOle(bytes)) {
      throw new ViewerError('Dokumen tidak didukung',
        'File ini dilindungi kata sandi, atau sebenarnya berformat .doc lama. Simpan sebagai .docx tanpa kata sandi.');
    }
    if (!isZip(bytes)) throw corrupt();

    let result;
    try {
      result = await window.mammoth.convertToHtml(
        { arrayBuffer: bytes.buffer },
        { styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"] }
      );
    } catch (_) {
      throw corrupt();
    }
    if (token !== session) return;

    // Dokumen dianggap tidak tepercaya: bersihkan HTML sebelum ditampilkan.
    const fragment = window.DOMPurify.sanitize(result.value, {
      RETURN_DOM_FRAGMENT: true,
      SANITIZE_DOM: true,
      FORBID_TAGS: ['style', 'form', 'input', 'button'],
      FORBID_ATTR: ['style']
    });
    const article = el('article', { className: 'doc' });
    article.append(fragment);
    if (!article.textContent.trim() && !article.querySelector('img')) {
      article.append(el('p', { className: 'muted', textContent: 'Dokumen ini kosong.' }));
    }
    article.querySelectorAll('table').forEach((table) => {
      if (table.parentElement.closest('table')) return;
      const wrap = el('div', { className: 'table-scroll' });
      table.replaceWith(wrap);
      wrap.append(table);
    });
    // Tautan luar tidak dibuka; tautan internal (catatan kaki) tetap berfungsi.
    article.addEventListener('click', (e) => {
      const link = e.target.closest('a[href]');
      if (!link) return;
      e.preventDefault();
      const href = link.getAttribute('href');
      if (href.startsWith('#')) {
        article.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView();
      }
    });
    ui.content.append(article);
  }

  /* ---------- Spreadsheet ---------- */

  function usedRange(sheet) {
    let rows = 0;
    let cols = 0;
    // !ref sering membengkak karena sel kosong berformat, jadi hitung dari sel yang berisi.
    for (const key of Object.keys(sheet)) {
      if (key[0] === '!') continue;
      const cell = sheet[key];
      if (cell.v === undefined || cell.v === '') continue;
      const { r, c } = window.XLSX.utils.decode_cell(key);
      rows = Math.max(rows, r + 1);
      cols = Math.max(cols, c + 1);
    }
    return { rows, cols };
  }

  function buildSheet(sheet) {
    const { utils } = window.XLSX;
    const { rows, cols: allCols } = usedRange(sheet);
    const wrap = el('div');
    if (!rows) {
      wrap.append(el('p', { className: 'notice', textContent: 'Sheet ini kosong.' }));
      return wrap;
    }
    const cols = Math.min(allCols, MAX_COLS);
    if (allCols > MAX_COLS) {
      wrap.append(el('p', { className: 'notice', textContent: `Hanya ${MAX_COLS} kolom pertama yang ditampilkan.` }));
    }

    const merged = new Map(); // alamat awal -> rentang
    const covered = new Set();
    for (const m of sheet['!merges'] || []) {
      if (m.s.r >= rows || m.s.c >= cols) continue;
      const end = { r: Math.min(m.e.r, rows - 1), c: Math.min(m.e.c, cols - 1) };
      merged.set(`${m.s.r}:${m.s.c}`, { rowSpan: end.r - m.s.r + 1, colSpan: end.c - m.s.c + 1 });
      for (let r = m.s.r; r <= end.r; r++) {
        for (let c = m.s.c; c <= end.c; c++) {
          if (r !== m.s.r || c !== m.s.c) covered.add(`${r}:${c}`);
        }
      }
    }

    const head = el('tr', {}, el('th'));
    for (let c = 0; c < cols; c++) head.append(el('th', { textContent: utils.encode_col(c) }));
    const body = el('tbody');
    const table = el('table', { className: 'sheet' }, el('thead', {}, head), body);
    const more = el('button', { type: 'button', className: 'btn more' });
    let next = 0;

    const appendRows = () => {
      const end = Math.min(next + ROW_CHUNK, rows);
      const data = utils.sheet_to_json(sheet, {
        header: 1,
        raw: false,
        defval: '',
        blankrows: true,
        range: { s: { r: next, c: 0 }, e: { r: end - 1, c: cols - 1 } }
      });
      const fragment = document.createDocumentFragment();
      for (let r = next; r < end; r++) {
        const tr = el('tr', {}, el('th', { textContent: r + 1 }));
        for (let c = 0; c < cols; c++) {
          if (covered.has(`${r}:${c}`)) continue;
          const td = el('td', { textContent: data[r - next]?.[c] ?? '' });
          Object.assign(td, merged.get(`${r}:${c}`));
          tr.append(td);
        }
        fragment.append(tr);
      }
      body.append(fragment);
      next = end;
      more.hidden = next >= rows;
      more.textContent = `Muat baris berikutnya (${next} dari ${rows})`;
    };

    more.addEventListener('click', appendRows);
    appendRows();
    wrap.append(table, more);
    return wrap;
  }

  function parseWorkbook(input, options) {
    try {
      return window.XLSX.read(input, options);
    } catch (err) {
      if (/password|encrypt/i.test(err?.message)) throw encrypted();
      throw corrupt();
    }
  }

  function showWorkbook(bytes, ext) {
    // .xlsx terenkripsi dibungkus kontainer OLE, bukan ZIP.
    if (ext === 'xlsx' && isOle(bytes)) throw encrypted();
    if (ext === 'xlsx' && !isZip(bytes)) throw corrupt();
    const book = parseWorkbook(bytes, { type: 'array' });
    setTabs(book.SheetNames, (i) => {
      ui.content.replaceChildren(buildSheet(book.Sheets[book.SheetNames[i]]));
    });
  }

  /* ---------- Teks, kode, CSV ---------- */

  function textView(text) {
    const wrap = el('div');
    if (text.length > MAX_TEXT_CHARS) {
      wrap.append(el('p', { className: 'notice', textContent: 'File sangat besar, hanya bagian awal yang ditampilkan.' }));
    }
    wrap.append(el('pre', { className: 'text', textContent: text.slice(0, MAX_TEXT_CHARS) || '(File kosong)' }));
    return wrap;
  }

  function showText(bytes, ext) {
    const text = decodeText(bytes);
    let other = null;
    let labels = [];

    if (ext === 'csv') {
      // raw: true menjaga nilai seperti "00123" tetap apa adanya.
      const book = parseWorkbook(text, { type: 'string', raw: true });
      other = () => buildSheet(book.Sheets[book.SheetNames[0]]);
      labels = ['Tabel', 'Teks'];
    } else if (ext === 'json' && text.length <= MAX_TEXT_CHARS) {
      try {
        const pretty = JSON.stringify(JSON.parse(text), null, 2);
        other = () => textView(pretty);
        labels = ['Rapi', 'Asli'];
      } catch (_) { /* JSON tidak valid: tampilkan apa adanya */ }
    }

    if (!other) {
      ui.content.append(textView(text));
      return;
    }
    // Angka sangat panjang bisa berubah saat JSON diformat ulang, jadi mulai dari "Asli".
    const start = ext === 'json' && /\d{16,}/.test(text) ? 1 : 0;
    setTabs(labels, (i) => ui.content.replaceChildren(i === 0 ? other() : textView(text)), start);
  }

  /* ---------- Gambar ---------- */

  async function showImage(file, token) {
    const url = URL.createObjectURL(file);
    cleanups.push(() => URL.revokeObjectURL(url));
    const img = new Image();
    img.alt = file.name;
    img.src = url;
    try {
      await img.decode();
    } catch (_) {
      throw corrupt();
    }
    if (token !== session) return;

    ui.content.style.height = '100%';
    ui.content.append(el('div', { className: 'image-wrap' }, img));

    let fit = 1;
    const measure = () => {
      fit = Math.min(ui.viewer.clientWidth / img.naturalWidth, ui.viewer.clientHeight / img.naturalHeight);
    };
    const layout = () => { img.style.width = `${img.naturalWidth * fit * zoom}px`; };
    const onResize = () => { measure(); layout(); };

    enableZoom(layout);
    onResize();
    window.addEventListener('resize', onResize);
    cleanups.push(() => window.removeEventListener('resize', onResize));
  }

  /* ---------- Buka & tutup ---------- */

  function reset() {
    session++;
    cleanups.forEach((fn) => fn());
    cleanups = [];
    zoomHandler = null;
    zoom = 1;
    setTabs([]);
    ui.content.replaceChildren();
    ui.content.removeAttribute('style');
    ui.content.hidden = true;
    ui.error.hidden = true;
    ui.loading.hidden = true;
    ui.zoomBar.hidden = true;
    ui.pageInfo.textContent = '';
    document.body.classList.remove('zoomable');
    ui.viewer.scrollTo(0, 0);
  }

  function closeFile() {
    reset();
    ui.home.hidden = false;
    ui.close.hidden = true;
    ui.fileName.textContent = 'Document Viewer';
  }

  function showError(err) {
    reset();
    ui.home.hidden = true;
    ui.errorTitle.textContent = err.title || 'Terjadi kesalahan';
    ui.errorMessage.textContent = err instanceof ViewerError
      ? err.message
      : 'File tidak bisa ditampilkan. Mungkin rusak atau terlalu besar untuk perangkat ini.';
    ui.error.hidden = false;
  }

  async function openFile(file) {
    reset();
    const token = session;
    ui.home.hidden = true;
    ui.close.hidden = false;
    ui.content.hidden = false;
    ui.loading.hidden = false;
    ui.fileName.textContent = file.name;

    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    const images = ['png', 'jpg', 'jpeg', 'webp'];
    const texts = ['txt', 'md', 'json', 'csv'];
    const supported = ['pdf', 'docx', 'xlsx', 'xls', ...images, ...texts];
    const legacy = { doc: '.docx', ppt: 'PDF', pptx: 'PDF' };

    try {
      if (legacy[ext]) {
        throw new ViewerError(`Format .${ext} belum didukung`,
          `Buka file di aplikasi office, simpan sebagai ${legacy[ext]}, lalu buka di sini.`);
      }
      if (!supported.includes(ext)) {
        throw new ViewerError('Format belum didukung',
          'Format yang didukung: PDF, DOCX, XLSX, XLS, CSV, TXT, MD, JSON, PNG, JPG, dan WEBP.');
      }
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        throw new ViewerError('File terlalu besar', `Ukuran maksimum adalah ${MAX_FILE_MB} MB.`);
      }

      // Beri kesempatan indikator loading tampil sebelum proses berat.
      await new Promise((resolve) => setTimeout(resolve, 30));

      if (images.includes(ext)) {
        await showImage(file, token);
      } else {
        const bytes = await readFile(file);
        if (token !== session) return;
        if (ext === 'pdf') await showPdf(bytes, token);
        else if (ext === 'docx') await showDocx(bytes, token);
        else if (ext === 'xlsx' || ext === 'xls') showWorkbook(bytes, ext);
        else showText(bytes, ext);
      }
      if (token === session) ui.loading.hidden = true;
    } catch (err) {
      console.error(err);
      if (token === session) showError(err);
    }
  }

  const pickFile = () => ui.fileInput.click();
  $('btnOpen').addEventListener('click', pickFile);
  $('btnOpenHome').addEventListener('click', pickFile);
  $('btnRetry').addEventListener('click', pickFile);
  ui.close.addEventListener('click', closeFile);

  ui.fileInput.addEventListener('change', () => {
    const file = ui.fileInput.files[0];
    ui.fileInput.value = ''; // agar file yang sama bisa dipilih lagi
    if (file) openFile(file);
  });

  // Tombol Back Android: tutup dokumen dulu, baru keluar aplikasi.
  plugins.App?.addListener('backButton', () => {
    if (ui.home.hidden) closeFile();
    else plugins.App.exitApp();
  });
})();
