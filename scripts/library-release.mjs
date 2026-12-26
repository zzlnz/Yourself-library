#!/usr/bin/env node
/**
 * 书库 GitHub Release 暂存与发布脚本
 *
 *   node scripts/library-release.mjs --tag library-v1                     # 仅暂存到 .release-library/
 *   node scripts/library-release.mjs --tag library-v1 --repo zzlnz/Yourself-library --publish
 *   node scripts/library-release.mjs --tag library-v1 --publish           # 仓库从 git remote origin 推断
 *
 * 说明：
 * - GitHub Release 附件不支持子目录，这里把 books/、audio/、audio/_extras/ 下文件全部拍平为「文件名」附件；
 *   应用仍按 manifest 相对路径请求，由 workers/library-proxy/src/index.js 映射到扁平附件名。
 * - 正常通过 `npm run library:release -- --tag library-v1 --publish` 调用（会先执行 library:sync）。
 * - 更新书库时换新 tag（如 library-v2）重新发布，并同步更新 Worker 的 LIBRARY_TAG 与 Pages 仓库变量 LIBRARY_BASE_URL（URL 不变时无需改）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_LIBRARY_DIR = path.join(ROOT, 'public', 'library');
const STAGE_DIR = path.join(ROOT, '.release-library');

function getArg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return '';
  return process.argv[index + 1] ?? '';
}

const TAG = getArg('--tag') || 'library-v1';
const REPO_ARG = getArg('--repo');
const PUBLISH = process.argv.includes('--publish');

function readManifest() {
  const manifestPath = path.join(PUBLIC_LIBRARY_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('缺少 public/library/manifest.json，请先运行 npm run library:sync（并确认 library/ 已恢复）');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const bookFiles = Object.values(manifest.books ?? {}).map((book) => book.pdf);
  const audioFiles = (manifest.audio ?? []).map((track) => track.file);
  if (bookFiles.length === 0 && audioFiles.length === 0) {
    throw new Error('书库 manifest 为空（缺少 library/ 资源？），无法发布书库 Release');
  }
  return ['manifest.json', ...bookFiles, ...audioFiles];
}

function stageAssets(relativeFiles) {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  const byName = new Map();
  const staged = [];
  for (const rel of relativeFiles) {
    const src = path.join(PUBLIC_LIBRARY_DIR, rel.replace(/^\/+/, ''));
    if (!fs.existsSync(src)) {
      throw new Error(`缺少资源文件：public/library/${rel}（请先运行 npm run library:sync）`);
    }
    const name = path.basename(rel);
    const existing = byName.get(name);
    if (existing) {
      throw new Error(`Release 附件名冲突：${existing} 与 ${rel} 都叫 ${name}`);
    }
    byName.set(name, rel);
    const dest = path.join(STAGE_DIR, name);
    try {
      fs.linkSync(src, dest);
    } catch {
      fs.copyFileSync(src, dest);
    }
    staged.push(dest);
  }
  return staged;
}

function resolveRepo() {
  if (REPO_ARG) return REPO_ARG;
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8' });
  const match = remote.status === 0 ? remote.stdout.trim().match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/) : null;
  if (!match) {
    throw new Error('无法从 git remote origin 推断 GitHub 仓库，请传入 --repo <owner>/<repo>');
  }
  return `${match[1]}/${match[2]}`;
}

function runGh(args) {
  const result = spawnSync('gh', args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main() {
  const relativeFiles = readManifest();
  const staged = stageAssets(relativeFiles);
  const totalBytes = staged.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  console.log(
    `✔ 已暂存 ${staged.length} 个附件到 ${path.relative(ROOT, STAGE_DIR)}/（${(totalBytes / 1024 / 1024).toFixed(0)} MB）`
  );

  if (!PUBLISH) {
    console.log('未指定 --publish，仅完成暂存。发布命令示例：');
    console.log(`  npm run library:release -- --tag ${TAG} --repo <owner>/<repo> --publish`);
    return;
  }

  if (spawnSync('gh', ['--version'], { encoding: 'utf8' }).status !== 0) {
    throw new Error('未找到 gh CLI，请先安装并执行 gh auth login');
  }
  const repo = resolveRepo();
  const releaseExists = spawnSync('gh', ['release', 'view', TAG, '--repo', repo], { stdio: 'ignore' }).status === 0;

  if (releaseExists) {
    console.log(`→ 向已有 Release ${TAG} 上传 ${staged.length} 个附件（同名附件覆盖）...`);
    const status = runGh(['release', 'upload', TAG, ...staged, '--repo', repo, '--clobber']);
    if (status !== 0) process.exit(status);
  } else {
    console.log(`→ 创建 Release ${TAG} 并上传 ${staged.length} 个附件...`);
    const status = runGh([
      'release', 'create', TAG, ...staged,
      '--repo', repo,
      '--title', `内置书库资源 ${TAG}`,
      '--notes', 'LexiScope 内置书库静态资源（PDF + 音频 + manifest.json），供 Cloudflare Worker 代理读取。',
      '--latest=false',
    ]);
    if (status !== 0) process.exit(status);
  }
  console.log(`✔ 书库 Release 已发布：https://github.com/${repo}/releases/tag/${TAG}`);
}

try {
  main();
} catch (err) {
  console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
