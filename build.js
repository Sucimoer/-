// 澪鸢 构建脚本：给静态资源生成 .br / .gz 预压缩包
//
// 为什么不在请求时压缩：Render 免费实例只有 0.1 CPU，实时压缩会让每个请求多几百毫秒，
// 反而更慢。构建时压一次，运行时直接吐文件，成本为零。
//
// 用法：
//   node build.js            # 增量：只处理没有压缩包、或源文件更新过的
//   node build.js --force    # 全部重压
//
// 输出：与源文件同目录的 xxx.js.br / xxx.js.gz（已被 .gitignore 忽略，不进仓库）
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const FORCE = process.argv.includes('--force');
const EXTS = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.txt', '.xml', '.svg']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.github', '.idea', '.vscode', '.cache', 'runtime']);
// 这些文件浏览器永远不会请求，压缩了也没人用，只会多出一堆 .br/.gz
const SKIP_FILES = new Set([
  'server.js', 'build.js', 'package.json', 'package-lock.json',
  'render.yaml', 'proxy-allowlist.json', 'proxy-allowlist.local.json'
]);

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue;
    if (name.charAt(0) === '_') continue;                 // 下划线开头 = 本地开发文件，不压缩也不上线
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (EXTS.has(path.extname(name).toLowerCase())) out.push(p);
  }
  return out;
}

// 压缩率太差（比如已经压缩过的 .svg 或极小文件）就没必要存，免得占体积
function worthIt(rawSize, packedSize) {
  return rawSize >= 1024 && packedSize < rawSize * 0.95;
}

function needsRebuild(src, target) {
  if (FORCE) return true;
  try {
    const t = fs.statSync(target);
    const s = fs.statSync(src);
    return t.mtimeMs < s.mtimeMs || t.size === 0;
  } catch (e) {
    return true;
  }
}

const files = walk(ROOT, []);
let rawTotal = 0, brTotal = 0, gzTotal = 0, done = 0, skipped = 0;

for (const file of files) {
  const buf = fs.readFileSync(file);
  rawTotal += buf.length;

  // brotli：质量 11 太慢，质量 9 在构建阶段完全够用
  if (needsRebuild(file, file + '.br')) {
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

  if (needsRebuild(file, file + '.gz')) {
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