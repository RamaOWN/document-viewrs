// Menyalin library dari node_modules ke www/vendor agar aplikasi berjalan tanpa internet.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const vendor = path.join(root, 'www', 'vendor');

const items = [
  ['pdfjs-dist/legacy/build/pdf.min.mjs', 'pdf.min.mjs'],
  ['pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['pdfjs-dist/cmaps', 'cmaps'],                   // PDF berhuruf CJK
  ['pdfjs-dist/standard_fonts', 'standard_fonts'], // PDF tanpa font tertanam
  ['pdfjs-dist/wasm', 'wasm'],                     // gambar JBIG2 / JPEG2000 (hasil scan)
  ['pdfjs-dist/iccs', 'iccs'],                     // profil warna
  ['mammoth/mammoth.browser.min.js', 'mammoth.browser.min.js'],
  ['xlsx/dist/xlsx.full.min.js', 'xlsx.full.min.js'],
  ['dompurify/dist/purify.min.js', 'purify.min.js']
];

fs.rmSync(vendor, { recursive: true, force: true });
fs.mkdirSync(vendor, { recursive: true });

for (const [from, to] of items) {
  const source = path.join(root, 'node_modules', from);
  if (!fs.existsSync(source)) {
    console.error(`Tidak ditemukan: ${source}\nJalankan "npm install" terlebih dahulu.`);
    process.exit(1);
  }
  fs.cpSync(source, path.join(vendor, to), { recursive: true });
  console.log(`OK  vendor/${to}`);
}
