// Menimpa MainActivity bawaan Capacitor dengan versi di native/.
// Folder android/ dibuat ulang di GitHub Actions, jadi perubahan native disimpan di luar folder itu.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { appId } = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));
const targetDir = path.join(root, 'android', 'app', 'src', 'main', 'java', ...appId.split('.'));
const target = path.join(targetDir, 'MainActivity.java');

if (!fs.existsSync(target)) {
  console.error(`Tidak ditemukan: ${target}\nJalankan "npx cap add android" terlebih dahulu.`);
  process.exit(1);
}

const source = fs.readFileSync(path.join(root, 'native', 'MainActivity.java'), 'utf8');
fs.writeFileSync(target, source.replace(/^package .*;/m, `package ${appId};`));
console.log('OK  MainActivity.java (edge-to-edge)');
