'use strict';
// CI orchestration only. This file is deliberately excluded from the npm package.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const NAME = 'koishi-plugin-chatgpt-bridge';
const REPOSITORY = 'Mlnikko/Koishi-GPT-Bridge';
const REGISTRY = 'https://registry.npmjs.org';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = (command, args, cwd = process.cwd()) => execFileSync(command, args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
}).trim();
const git = (args, cwd) => run('git', args, cwd);

function stableVersion(version) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, '仅支持稳定版本 x.y.z');
  return version.split('.').map(BigInt);
}
function newerThan(a, b) {
  const left = stableVersion(a), right = stableVersion(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
}
function validateVersions(pkg, lock, manifest, tag) {
  assert.equal(pkg.name, NAME);
  assert.notEqual(pkg.private, true);
  stableVersion(pkg.version);
  assert.equal(tag, 'v' + pkg.version, '标签必须与插件版本一致');
  assert.equal(lock.version, pkg.version, '锁文件版本不一致');
  assert.equal(lock.packages[''].version, pkg.version, '锁文件根包版本不一致');
  assert.equal(manifest.version, pkg.version, '扩展版本不一致');
  assert.equal(pkg.repository.url, 'git+https://github.com/' + REPOSITORY + '.git');
}
function plan(env = process.env, cwd = process.cwd()) {
  const event = env.GITHUB_EVENT_NAME || 'workflow_dispatch';
  const publish = event === 'push' || (event === 'workflow_dispatch' && env.RELEASE_PUBLISH === 'true');
  if (publish) {
    assert.equal(env.GITHUB_REPOSITORY, REPOSITORY, '不能从其他仓库发布');
    if (event === 'workflow_dispatch') assert.equal(env.GITHUB_REF, 'refs/heads/main', '手动正式发布必须从 main 启动');
    else assert.ok(env.GITHUB_REF?.startsWith('refs/tags/'), '自动发布只接受版本标签');
  }
  const requested = event === 'push' ? env.GITHUB_REF?.slice('refs/tags/'.length) : env.RELEASE_TAG;
  if (requested) { assert.ok(requested.startsWith('v')); stableVersion(requested.slice(1)); }
  if (publish) assert.ok(requested, '正式发布需要已存在的版本标签');
  const ref = git(['rev-parse', requested ? 'refs/tags/' + requested + '^{commit}' : 'HEAD'], cwd);
  assert.match(ref, /^[a-f0-9]{40}$/);
  if (publish) git(['merge-base', '--is-ancestor', ref, 'refs/remotes/origin/main'], cwd);
  const readAtRef = file => JSON.parse(git(['show', ref + ':' + file], cwd));
  const pkg = readAtRef('package.json');
  const tag = requested || 'v' + pkg.version;
  validateVersions(pkg, readAtRef('package-lock.json'), readAtRef('browser-extension/manifest.json'), tag);
  // A pre-automation tag cannot run the release steps from its own checkout.
  git(['cat-file', '-e', ref + ':scripts/release.cjs'], cwd);
  return { ref, tag, version: pkg.version, publish };
}
function output(values) {
  if (process.env.GITHUB_OUTPUT) {
    for (const [key, value] of Object.entries(values)) {
      assert.ok(!String(value).includes('\n'));
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
    }
  }
  console.log(JSON.stringify(values));
}
function releaseNotes(source, version, tag) {
  const lines = source.split('\n');
  const start = lines.findIndex(line => line.startsWith('## ' + version + ' · '));
  assert.ok(start >= 0, '更新记录中缺少目标版本');
  let end = lines.findIndex((line, i) => i > start && /^## /.test(line));
  if (end < 0) end = lines.length;
  const notes = lines.slice(start + 1, end).join('\n').trim();
  assert.ok(notes, '目标版本更新记录为空');
  return `npm：[${NAME}@${version}](https://www.npmjs.com/package/${NAME}/v/${version})\n\n`
    + notes.replace(/\]\(([^)]+)\)/g, (match, target) => {
      if (/^(?:[a-z]+:|#|\/)/i.test(target)) return match;
      return '](https://github.com/' + REPOSITORY + '/blob/' + tag + '/docs/' + target + ')';
    }) + '\n';
}
function prepare(env = process.env, cwd = process.cwd()) {
  const pkg = json(path.join(cwd, 'package.json')), tag = env.RELEASE_TAG;
  validateVersions(pkg, json(path.join(cwd, 'package-lock.json')), json(path.join(cwd, 'browser-extension/manifest.json')), tag);
  assert.ok(['true', 'false'].includes(env.RELEASE_PUBLISH), '缺少发布/演练标记');
  const archive = `${NAME}-${pkg.version}.tgz`, dist = path.join(cwd, 'dist');
  const report = json(path.join(dist, 'package-validation.json'));
  assert.equal(report.name, pkg.name); assert.equal(report.version, pkg.version);
  assert.equal(sha256(fs.readFileSync(path.join(dist, archive))), report.sha256, '发行包与验收报告不一致');
  const release = { name: NAME, version: pkg.version, tag, archive, sha256: report.sha256,
    commit: git(['rev-parse', 'HEAD'], cwd), publish: env.RELEASE_PUBLISH === 'true' };
  fs.writeFileSync(path.join(dist, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  fs.writeFileSync(path.join(dist, 'SHA256SUMS'), release.sha256 + '  ' + archive + '\n');
  fs.writeFileSync(path.join(dist, 'release-notes.md'), releaseNotes(fs.readFileSync(path.join(cwd, 'docs/release-notes.md'), 'utf8'), pkg.version, tag));
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY,
    `## ${release.publish ? '发布包已验收' : '演练通过，不发布'}\n\n版本：${release.version}\n\n提交：${release.commit}\n\nSHA-256：${release.sha256}\n`);
  return release;
}
function readRelease(cwd = process.cwd()) {
  const release = json(path.join(cwd, 'dist/release.json'));
  stableVersion(release.version);
  assert.equal(release.name, NAME);
  assert.equal(release.tag, 'v' + release.version);
  assert.equal(release.archive, `${NAME}-${release.version}.tgz`);
  assert.equal(release.publish, true, '演练产物不能用于正式发布');
  assert.equal(release.commit, git(['rev-parse', 'HEAD'], cwd), '发行包来源提交不一致');
  const pkg = json(path.join(cwd, 'package.json'));
  validateVersions(pkg, json(path.join(cwd, 'package-lock.json')), json(path.join(cwd, 'browser-extension/manifest.json')), release.tag);
  assert.equal(sha256(fs.readFileSync(path.join(cwd, 'dist', release.archive))), release.sha256, '发行包内容已变化');
  return release;
}
async function registryMetadata(fetcher = fetch) {
  const response = await fetcher(REGISTRY + '/' + NAME, {
    headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error('npm 元数据请求失败：HTTP ' + response.status);
  return response.json();
}
function publishDecision(release, metadata) {
  if (metadata.versions?.[release.version]) return 'verify-existing';
  const latest = metadata['dist-tags']?.latest;
  if (latest) assert.ok(newerThan(release.version, latest), '新版本必须高于 npm latest，禁止降级');
  return 'publish';
}
async function publishedBytes(release, metadata, fetcher = fetch) {
  const version = metadata.versions?.[release.version];
  if (!version) return null;
  const url = new URL(version.dist.tarball);
  assert.equal(url.origin, REGISTRY, '发行包下载地址不是 npm 官方仓库');
  const response = await fetcher(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error('npm 发行包下载失败：HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(sha256(bytes), release.sha256, 'npm 同版本已存在不同内容；必须更换版本号，不能覆盖');
  return bytes;
}
async function waitPublished(release, { timeoutMs = 10 * 60 * 1000, fetcher = fetch, pause = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const metadata = await registryMetadata(fetcher);
    const bytes = await publishedBytes(release, metadata, fetcher);
    if (bytes) return { bytes, metadata };
    if (Date.now() >= deadline) throw Error('npm 仍未公开目标版本；请稍后重跑此版本工作流');
    console.log('等待 npm 公开 ' + release.version + '…');
    await pause(15000);
  }
}
async function publish(cwd = process.cwd()) {
  const release = readRelease(cwd), metadata = await registryMetadata();
  if (publishDecision(release, metadata) === 'verify-existing') {
    await publishedBytes(release, metadata);
    console.log('npm 已有完全相同的版本，继续安装验收与 Release 收尾。');
    return;
  }
  execFileSync('npm', ['publish', path.join(cwd, 'dist', release.archive), '--access', 'public',
    '--tag', 'latest', '--ignore-scripts', '--registry=' + REGISTRY], { cwd, stdio: 'inherit' });
  const result = await waitPublished(release);
  assert.equal(result.metadata['dist-tags']?.latest, release.version, 'npm latest 未指向本次版本');
}
async function verify(cwd = process.cwd()) {
  const release = readRelease(cwd), { bytes } = await waitPublished(release);
  const archive = path.join(cwd, 'dist', release.archive);
  fs.writeFileSync(archive, bytes);
  output({ archive });
  console.log('公开 npm 发行包与验收包逐字节校验通过。');
}
async function github(cwd = process.cwd()) {
  const release = readRelease(cwd), dist = path.join(cwd, 'dist');
  const assets = [release.archive, 'package-validation.json', 'SHA256SUMS'];
  let existing;
  try { existing = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/releases/tags/${release.tag}`], cwd)); }
  catch (err) { if (!String(err.stderr).includes('HTTP 404')) throw err; }
  if (!existing) {
    // Stage the GitHub release so a failed asset upload is recoverable without
    // making an incomplete release visible to users.
    run('gh', ['release', 'create', release.tag, '--repo', REPOSITORY, '--verify-tag', '--draft',
      '--title', release.version + ' · Koishi AI Chat Bridge', '--notes-file', path.join(dist, 'release-notes.md')], cwd);
    existing = { assets: [], draft: true };
  }
  for (const file of assets) {
    const previous = existing.assets.find(asset => asset.name === file);
    if (previous) {
      if (file === 'package-validation.json') {
        // A rerun may use a newer Node patch. Preserve the original report as
        // long as it describes the same package bytes instead of replacing it.
        const report = JSON.parse(run('gh', ['api', `repos/${REPOSITORY}/releases/assets/${previous.id}`,
          '-H', 'Accept: application/octet-stream'], cwd));
        assert.equal(report.name, release.name); assert.equal(report.version, release.version);
        assert.equal(report.sha256, release.sha256, '已有安装验收报告不是本次发行包');
      } else assert.equal(previous.digest, 'sha256:' + sha256(fs.readFileSync(path.join(dist, file))), 'GitHub Release 附件内容冲突：' + file);
    } else run('gh', ['release', 'upload', release.tag, path.join(dist, file), '--repo', REPOSITORY], cwd);
  }
  if (existing.draft) {
    const metadata = await registryMetadata();
    run('gh', ['release', 'edit', release.tag, '--repo', REPOSITORY, '--draft=false',
      '--latest=' + (metadata['dist-tags']?.latest === release.version)], cwd);
  }
  console.log('https://github.com/' + REPOSITORY + '/releases/tag/' + release.tag);
}

module.exports = { stableVersion, newerThan, validateVersions, plan, releaseNotes, prepare, readRelease,
  publishDecision, publishedBytes, waitPublished, sha256 };
if (require.main === module) {
  const commands = { plan: () => output(plan()), prepare: () => output(prepare()), publish, verify, github };
  const action = commands[process.argv[2]];
  Promise.resolve().then(() => { assert.ok(action, '用法：release.cjs plan|prepare|publish|verify|github'); return action(); })
    .catch(err => { console.error(err.stack || err); process.exitCode = 1; });
}
