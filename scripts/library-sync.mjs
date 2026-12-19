#!/usr/bin/env node
/**
 * 内置书库同步与校验脚本
 *
 *   node scripts/library-sync.mjs           # 默认：容错同步（扫描 library/ → 生成 manifest → 重建 public/library/）
 *   node scripts/library-sync.mjs --check   # 严格校验：数量、文件头、大小、归档、无多余文件、清单一致
 *
 * 约定：
 * - `library/` 是用户内容源目录（不进 Git），`src/data/libraryCatalog.json` 是权威清单（进 Git）。
 * - `public/library/` 是纯生成物（不进 Git），由本脚本整体重建，不手改。
 * - 新克隆或 CI 环境没有 library/ 时，默认模式写出空 manifest 并正常退出，应用照常构建。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIBRARY_DIR = path.join(ROOT, 'library');
const PUBLIC_LIBRARY_DIR = path.join(ROOT, 'public', 'library');
const CATALOG_PATH = path.join(ROOT, 'src', 'data', 'libraryCatalog.json');
const CHECK_ONLY = process.argv.includes('--check');
const LEVEL_ORDER = { PRE: 0, L1: 1, L2: 2, L3: 3 };

// 仅配对到已有内置书、没有本地 PDF 的 6 条音频（校验时用于数量断言与白名单）
const SEED_ONLY_AUDIO_IDS = new Set([
  'ng-l1-polar-bears',
  'ng-l1-butterfly',
  'ng-l1-red-pandas',
  'ng-l1-ants',
  'ng-l1-storms',
  'ng-l2-sharks',
]);

function readCatalog() {
  const raw = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  if (
    !raw ||
    raw.version !== 1 ||
    !Array.isArray(raw.books) ||
    !Array.isArray(raw.extraAudio) ||
    !Array.isArray(raw.seedOnlyAudio)
  ) {
    throw new Error('libraryCatalog.json 结构不合法（需要 version:1 + books[] + extraAudio[] + seedOnlyAudio[]）');
  }
  return raw;
}

function safeStat(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function hasPdfMagic(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(5);
    const read = fs.readSync(fd, buf, 0, 5, 0);
    return read === 5 && buf.toString('latin1') === '%PDF-';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function listFilesRecursive(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** 扫描 library/ 与 catalog，生成 manifest 与问题列表 */
function buildManifest(catalog) {
  const issues = [];
  const libraryExists = fs.existsSync(LIBRARY_DIR);
  const books = {};
  const audio = [];

  const sortedBooks = [...catalog.books].sort((a, b) => a.bookId.localeCompare(b.bookId));
  for (const entry of sortedBooks) {
    const pdfAbs = path.join(LIBRARY_DIR, entry.pdf);
    const stat = safeStat(pdfAbs);
    if (!stat) {
      issues.push(`缺少 PDF：library/${entry.pdf}（${entry.title}）`);
    } else if (!hasPdfMagic(pdfAbs)) {
      issues.push(`PDF 文件头损坏（不是 %PDF-）：library/${entry.pdf}`);
    } else {
      books[entry.bookId] = { pdf: entry.pdf, bytes: stat.size };
    }

    if (entry.audio) {
      const audioAbs = path.join(LIBRARY_DIR, entry.audio.file);
      const audioStat = safeStat(audioAbs);
      if (!audioStat) {
        issues.push(`缺少配对音频：library/${entry.audio.file}（${entry.title}）`);
      } else {
        audio.push({
          id: entry.bookId,
          title: entry.title,
          level: entry.audio.level,
          bookId: entry.bookId,
          file: entry.audio.file,
          durationSec: typeof entry.audio.durationSec === 'number' ? entry.audio.durationSec : null,
        });
      }
    }
  }

  for (const extra of [...catalog.extraAudio].sort((a, b) => a.id.localeCompare(b.id))) {
    const abs = path.join(LIBRARY_DIR, extra.file);
    const stat = safeStat(abs);
    if (!stat) {
      issues.push(`缺少独立音频：library/${extra.file}（${extra.title}）`);
    } else {
      audio.push({
        id: extra.id,
        title: extra.title,
        level: extra.level,
        bookId: null,
        file: extra.file,
        durationSec: typeof extra.durationSec === 'number' ? extra.durationSec : null,
      });
    }
  }

  for (const seedOnly of [...catalog.seedOnlyAudio].sort((a, b) => a.id.localeCompare(b.id))) {
    const abs = path.join(LIBRARY_DIR, seedOnly.file);
    const stat = safeStat(abs);
    if (!stat) {
      issues.push(`缺少仅配内置书的音频：library/${seedOnly.file}（${seedOnly.title}）`);
    } else {
      audio.push({
        id: seedOnly.id,
        title: seedOnly.title,
        level: seedOnly.level,
        bookId: seedOnly.id,
        file: seedOnly.file,
        durationSec: typeof seedOnly.durationSec === 'number' ? seedOnly.durationSec : null,
      });
    }
  }

  audio.sort((a, b) => {
    const byLevel = (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9);
    return byLevel !== 0 ? byLevel : a.id.localeCompare(b.id);
  });

  // 白名单校验：配对音频必须是本地书或有 PDF 的已有种子书、或 6 条 seed-only
  const catalogBookIds = new Set(catalog.books.map((b) => b.bookId));
  for (const item of audio) {
    if (!item.bookId) continue;
    if (!catalogBookIds.has(item.id) && !SEED_ONLY_AUDIO_IDS.has(item.id)) {
      issues.push(`配对音频目标既不在本地书清单也不是允许的已有种子书：${item.id}`);
    }
  }

  const manifest = { version: 1, books, audio };

  // 未登记文件检查
  const catalogPdfFiles = new Set(catalog.books.map((b) => b.pdf));
  const actualBookFiles = listFilesRecursive(path.join(LIBRARY_DIR, 'books'));
  for (const rel of actualBookFiles) {
    if (!catalogPdfFiles.has(`books/${rel}`)) issues.push(`未登记的 PDF：library/books/${rel}`);
  }
  const catalogAudioFiles = new Set([
    ...catalog.books.filter((b) => b.audio).map((b) => b.audio.file),
    ...catalog.extraAudio.map((a) => a.file),
    ...catalog.seedOnlyAudio.map((a) => a.file),
  ]);
  const actualAudioFiles = listFilesRecursive(path.join(LIBRARY_DIR, 'audio')).map((rel) => `audio/${rel}`);
  for (const rel of actualAudioFiles) {
    if (!catalogAudioFiles.has(rel)) issues.push(`未登记的音频：library/${rel}`);
  }

  return { manifest, issues, libraryExists };
}

function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function collectSyncedAssetPaths(manifest) {
  const paths = [];
  for (const book of Object.values(manifest.books)) paths.push(book.pdf);
  for (const track of manifest.audio) paths.push(track.file);
  return paths.sort();
}

/** 把源文件硬链接到 public/library/（失败时回退复制） */
function linkOrCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.linkSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
  }
}

function rebuildPublicLibrary(manifest) {
  fs.rmSync(PUBLIC_LIBRARY_DIR, { recursive: true, force: true });
  fs.mkdirSync(PUBLIC_LIBRARY_DIR, { recursive: true });
  let linked = 0;
  for (const rel of collectSyncedAssetPaths(manifest)) {
    linkOrCopy(path.join(LIBRARY_DIR, rel), path.join(PUBLIC_LIBRARY_DIR, rel));
    linked += 1;
  }
  fs.writeFileSync(path.join(PUBLIC_LIBRARY_DIR, 'manifest.json'), serializeManifest(manifest), 'utf8');
  return linked;
}

function runSync() {
  const catalog = readCatalog();
  const { manifest, issues, libraryExists } = buildManifest(catalog);
  const linked = rebuildPublicLibrary(manifest);

  if (!libraryExists) {
    console.log('ℹ 未找到 library/（新克隆或 CI 环境）：已生成空 manifest，应用将自动隐藏内置阅读入口。');
    return;
  }
  if (issues.length > 0) {
    console.log(`⚠ 书库同步完成，但有 ${issues.length} 条提醒（缺失/异常项已从 manifest 跳过，运行 npm run library:verify 查看详情）：`);
    for (const issue of issues.slice(0, 12)) console.log(`  - ${issue}`);
    if (issues.length > 12) console.log(`  … 其余 ${issues.length - 12} 条`);
  }
  console.log(
    `✔ 已同步 public/library：${Object.keys(manifest.books).length} 本 PDF、${manifest.audio.length} 条音频（${linked} 个资源文件 + manifest.json）`
  );
}

function runCheck() {
  const catalog = readCatalog();
  const { manifest, issues, libraryExists } = buildManifest(catalog);
  const errors = [];

  if (!libraryExists) errors.push('缺少 library/ 目录（请先运行 npm run library:organize 或恢复资源）');
  errors.push(...issues);

  const bookCount = Object.keys(manifest.books).length;
  const pairedLocalCount = catalog.books.filter((b) => b.audio).length;
  const expectedAudioCount = pairedLocalCount + SEED_ONLY_AUDIO_IDS.size + catalog.extraAudio.length;
  if (catalog.books.length !== 83) errors.push(`catalog 书目数量应为 83，实际 ${catalog.books.length}`);
  if (bookCount !== 83) errors.push(`可用规范 PDF 应为 83，实际 ${bookCount}`);
  if (manifest.audio.length !== expectedAudioCount) {
    errors.push(`可用音频应为 ${expectedAudioCount}（配对 ${pairedLocalCount + SEED_ONLY_AUDIO_IDS.size} + 独立 ${catalog.extraAudio.length}），实际 ${manifest.audio.length}`);
  }

  const seedOnlyFound = manifest.audio.filter((a) => a.bookId && !catalog.books.some((b) => b.bookId === a.bookId));
  if (seedOnlyFound.length !== SEED_ONLY_AUDIO_IDS.size) {
    errors.push(`仅配对已有内置书的音频应为 ${SEED_ONLY_AUDIO_IDS.size} 条，实际 ${seedOnlyFound.length}`);
  }

  const archiveFiles = listFilesRecursive(path.join(LIBRARY_DIR, 'archive', 'l0-landscape'));
  if (archiveFiles.length !== 12) errors.push(`归档旧横版 PDF 应为 12 本，实际 ${archiveFiles.length}`);

  // 校验 public/library 是否为最新生成物
  const expectedManifestText = serializeManifest(manifest);
  const syncedManifestPath = path.join(PUBLIC_LIBRARY_DIR, 'manifest.json');
  let syncedManifestText = null;
  try {
    syncedManifestText = fs.readFileSync(syncedManifestPath, 'utf8');
  } catch {
    errors.push('缺少 public/library/manifest.json（请运行 npm run library:sync）');
  }
  if (syncedManifestText !== null && syncedManifestText !== expectedManifestText) {
    errors.push('public/library/manifest.json 与当前 library/ + catalog 不一致（请运行 npm run library:sync）');
  }

  const expectedAssets = collectSyncedAssetPaths(manifest);
  const expectedAssetSet = new Set(expectedAssets);
  for (const rel of expectedAssets) {
    const stat = safeStat(path.join(PUBLIC_LIBRARY_DIR, rel));
    if (!stat) errors.push(`public/library 缺少资源：${rel}`);
  }
  const actualPublicFiles = listFilesRecursive(PUBLIC_LIBRARY_DIR).filter((rel) => rel !== 'manifest.json');
  for (const rel of actualPublicFiles) {
    if (!expectedAssetSet.has(rel)) errors.push(`public/library 存在多余文件：${rel}`);
  }

  if (errors.length > 0) {
    console.error(`✖ 书库校验失败（${errors.length} 项）：`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(
    `✔ 书库校验通过：83 本 PDF、${expectedAudioCount} 条音频（配对 ${pairedLocalCount + SEED_ONLY_AUDIO_IDS.size} + 独立 ${catalog.extraAudio.length}）、12 本归档、public/library 清单一致`
  );
}

try {
  if (CHECK_ONLY) runCheck();
  else runSync();
} catch (err) {
  console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
