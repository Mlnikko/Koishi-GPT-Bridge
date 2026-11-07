'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { plan, prepare, readRelease, releaseNotes, publishDecision, publishedBytes, waitPublished, sha256 } = require('../scripts/release.cjs');
const repository = 'Mlnikko/Koishi-GPT-Bridge', name = 'koishi-plugin-chatgpt-bridge';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('package.json', { name, version: '1.2.3', repository: { url: 'git+https://github.com/' + repository + '.git' } });
  write('package-lock.json', { version: '1.2.3', packages: { '': { version: '1.2.3' } } });
  write('browser-extension/manifest.json', { version: '1.2.3' });
  write('scripts/release.cjs', '// workflow exists');
  write('docs/release-notes.md', '# Notes\n\n## 1.2.3 · 2026-11-07\n\nChange. [Guide](installation.md#upgrade)\n\n## 1.2.2 · Earlier\n\nOld change.');
  git('init'); git('add', '.'); git('commit', '-m', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', commit); git('tag', 'v1.2.3');
  return { root, git, write, commit };
}
const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v1.2.3', GITHUB_REPOSITORY: repository };

test('release tags must match all package versions and belong to main', t => {
  const f = fixture(t);
  assert.deepEqual(plan(push, f.root), { ref: f.commit, tag: 'v1.2.3', version: '1.2.3', publish: true });
  f.git('tag', 'v1.2.4');
  assert.throws(() => plan({ ...push, GITHUB_REF: 'refs/tags/v1.2.4' }, f.root), /标签/);
  f.write('extra.txt', 'unmerged'); f.git('add', '.'); f.git('commit', '-m', 'unmerged');
  f.git('tag', '-f', 'v1.2.3');
  assert.throws(() => plan(push, f.root), /merge-base/);
});

test('pull requests and default manual runs are previews; real dispatch requires main and a tag', t => {
  const f = fixture(t);
  assert.equal(plan({ GITHUB_EVENT_NAME: 'pull_request', RELEASE_PUBLISH: 'true' }, f.root).publish, false);
  assert.equal(plan({}, f.root).publish, false);
  assert.throws(() => plan({ GITHUB_EVENT_NAME: 'workflow_dispatch', RELEASE_PUBLISH: 'true',
    GITHUB_REPOSITORY: repository, GITHUB_REF: 'refs/heads/feature/test', RELEASE_TAG: 'v1.2.3' }, f.root), /main/);
  assert.throws(() => plan({ GITHUB_EVENT_NAME: 'workflow_dispatch', RELEASE_PUBLISH: 'true',
    GITHUB_REPOSITORY: repository, GITHUB_REF: 'refs/heads/main' }, f.root), /版本标签/);
  assert.throws(() => plan({ ...push, GITHUB_REPOSITORY: 'someone/fork' }, f.root), /其他仓库/);
  for (const tag of ['v1.2.3; echo unsafe', 'v01.2.3', '../../main', 'v1.2.3-beta.1'])
    assert.throws(() => plan({ RELEASE_TAG: tag }, f.root));
});

test('a matching tag cannot publish an extension with a different version', t => {
  const f = fixture(t);
  f.write('browser-extension/manifest.json', { version: '1.2.2' });
  f.git('add', '.'); f.git('commit', '-m', 'version mismatch');
  f.git('update-ref', 'refs/remotes/origin/main', f.git('rev-parse', 'HEAD')); f.git('tag', '-f', 'v1.2.3');
  assert.throws(() => plan(push, f.root), /扩展版本/);
});

test('release artifacts bind validated bytes to a source commit and reject previews or tampering', t => {
  const f = fixture(t), archive = `${name}-1.2.3.tgz`;
  f.write('dist/' + archive, 'validated bytes');
  f.write('dist/package-validation.json', { name, version: '1.2.3', sha256: sha256(Buffer.from('validated bytes')) });
  prepare({ RELEASE_TAG: 'v1.2.3', RELEASE_PUBLISH: 'false' }, f.root);
  assert.throws(() => readRelease(f.root), /演练/);
  prepare({ RELEASE_TAG: 'v1.2.3', RELEASE_PUBLISH: 'true' }, f.root);
  assert.equal(readRelease(f.root).commit, f.commit);
  f.write('dist/' + archive, 'different bytes');
  assert.throws(() => readRelease(f.root), /内容已变化/);
  assert.throws(() => prepare({ RELEASE_TAG: 'v1.2.3', RELEASE_PUBLISH: 'true' }, f.root), /验收报告/);
});

test('release notes use only the target version and resolve its document links', () => {
  const notes = releaseNotes('## 1.2.3 · today\nNew [guide](installation.md).\n## 1.2.2 · earlier\nOld text.', '1.2.3', 'v1.2.3');
  assert.match(notes, /blob\/v1.2.3\/docs\/installation.md/);
  assert.ok(!notes.includes('Old text'));
  assert.throws(() => releaseNotes('## 1.2.2 · today', '1.2.3', 'v1.2.3'), /缺少/);
});

test('published versions are verified instead of overwritten, and older new versions cannot move latest backwards', () => {
  const metadata = { 'dist-tags': { latest: '1.10.0' }, versions: { '1.2.3': {} } };
  assert.equal(publishDecision({ version: '1.2.3' }, metadata), 'verify-existing');
  assert.equal(publishDecision({ version: '1.10.1' }, metadata), 'publish');
  assert.throws(() => publishDecision({ version: '1.9.9' }, metadata), /禁止降级/);
});

test('registry verification rejects conflicting bytes and non-npm download URLs', async () => {
  const bytes = Buffer.from('published package'), release = { version: '1.2.3', sha256: sha256(bytes) };
  const metadata = { versions: { '1.2.3': { dist: { tarball: 'https://registry.npmjs.org/package.tgz' } } } };
  const fetcher = async () => ({ ok: true, arrayBuffer: async () => bytes });
  assert.deepEqual(await publishedBytes(release, metadata, fetcher), bytes);
  await assert.rejects(publishedBytes({ ...release, sha256: sha256(Buffer.from('other')) }, metadata, fetcher), /不同内容/);
  metadata.versions['1.2.3'].dist.tarball = 'https://example.invalid/package.tgz';
  await assert.rejects(publishedBytes(release, metadata, fetcher), /官方仓库/);
});

test('a registry outage or propagation timeout cannot be reported as successful publication', async () => {
  await assert.rejects(waitPublished({ version: '1.2.3' }, { timeoutMs: 0,
    fetcher: async () => ({ ok: false, status: 503 }) }), /503/);
  await assert.rejects(waitPublished({ version: '1.2.3' }, { timeoutMs: 0,
    fetcher: async () => ({ ok: true, json: async () => ({ versions: {} }) }) }), /仍未公开/);
});
