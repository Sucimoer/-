'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const FORCE = process.argv.includes('--force');
const EXTS = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.txt', '.xml', '.svg']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.github', '.idea', '.vscode', '.cache', 'runtime']);
const SKIP_FILES = new Set([
  'server.js', 'build.js', 'package.json', 'package-lock.json',
  'render.yaml', 'proxy-allowlist.json', 'proxy-allowlist.local.json'
]);

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    if (name.charAt(0) === '_') continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (EXTS.has(path.extname(name).toLowerCase())) out.push(p);
  }
  return out;
}

function worthIt(rawSize, packedSize) {
  return rawSize >= 1024 && packedSize < rawSize * 0.95;
}

const crypto = require('crypto');

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function needsRebuild(src, target, srcBuf) {
  if (FORCE) return true;

  let packed;
  try {
    packed = fs.readFileSync(target);
  } catch (e) {
    return true;
  }
  if (!packed.length) return true;

  let plain;
  try {
    plain = target.endsWith('.br')
      ? zlib.brotliDecompressSync(packed)
      : zlib.gunzipSync(packed);
  } catch (e) {
    return true;
  }

  return sha1(plain) !== sha1(srcBuf);
}

const files = walk(ROOT, []);
let rawTotal = 0, brTotal = 0, gzTotal = 0, done = 0, skipped = 0;

for (const file of files) {
  const buf = fs.readFileSync(file);
  rawTotal += buf.length;

  if (needsRebuild(file, file + '.br', buf)) {
    const br = zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length
      }
    });
    if (worthIt(buf.length, br.length)) {
      fs.writeFileSync(file + '.br', br);
      brTotal += br.length;
      done++;
    } else {
      try { fs.unlinkSync(file + '.br'); } catch (e) {}
      brTotal += buf.length;
      skipped++;
    }
  } else {
    try { brTotal += fs.statSync(file + '.br').size; } catch (e) { brTotal += buf.length; }
  }

  if (needsRebuild(file, file + '.gz', buf)) {
    const gz = zlib.gzipSync(buf, { level: 9 });
    if (worthIt(buf.length, gz.length)) {
      fs.writeFileSync(file + '.gz', gz);
      gzTotal += gz.length;
    } else {
      try { fs.unlinkSync(file + '.gz'); } catch (e) {}
      gzTotal += buf.length;
    }
  } else {
    try { gzTotal += fs.statSync(file + '.gz').size; } catch (e) { gzTotal += buf.length; }
  }
}

const pct = function (a, b) { return b ? (a / b * 100).toFixed(0) + '%' : '-'; };
console.log('构建完成，处理 ' + files.length + ' 个文本资源，新生成 ' + done + ' 个压缩包');
console.log('  原始:   ' + (rawTotal / 1024).toFixed(1) + ' KB');
console.log('  brotli: ' + (brTotal / 1024).toFixed(1) + ' KB (' + pct(brTotal, rawTotal) + ')');
console.log('  gzip:   ' + (gzTotal / 1024).toFixed(1) + ' KB (' + pct(gzTotal, rawTotal) + ')');
if (skipped) console.log('  （' + skipped + ' 个文件压缩收益不足，已跳过）');