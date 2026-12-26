import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const git = (dir, args, { input, env, maxBuffer = 2e6, encoding = 'utf8' } = {}) => new Promise((ok, fail) => {
  const c = execFile('git', ['--git-dir', dir, ...args],
    { env: { ...process.env, ...env }, maxBuffer, encoding }, (e, out) => e ? fail(e) : ok(out));
  c.stdin.on('error', () => {});
  c.stdin.end(input);
});
export const head = (dir, b = 'main') => git(dir, ['show-ref', '--verify', '--hash', `refs/heads/${b}`]).then(s => s.trim(), () => null);
const DIFF = ['--no-ext-diff', '--no-textconv', '--no-color'];

export async function tree(dir, p = '', b = 'main') {
  if (!await head(dir, b)) return [];
  const out = await git(dir, ['ls-tree', '-z', `refs/heads/${b}:${p}`]);
  return out.split('\0').filter(Boolean).map(l => {
    const [meta, name] = l.split('\t');
    return { name, type: meta.split(' ')[1] };
  });
}
export const blob = async (dir, p, b = 'main') => {
  if (!await head(dir, b)) throw new Error('NO_BRANCH');
  const data = await git(dir, ['cat-file', 'blob', `refs/heads/${b}:${p}`], { encoding: 'buffer' });
  try {
    if (data.includes(0)) throw new Error();
    return { content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) };
  } catch { return { content: '', binary: true }; }
};
export const branches = async dir => (await git(dir, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'])).split('\n').filter(Boolean);
export async function createBranch(dir, name, from) {
  const sha = await head(dir, from);
  if (!sha) throw new Error('NO_BRANCH');
  await git(dir, ['check-ref-format', `refs/heads/${name}`]);
  await git(dir, ['update-ref', `refs/heads/${name}`, sha, '0'.repeat(40)]);
}
export async function deleteBranch(dir, name) {
  if (name === 'main' || !await head(dir, name)) throw new Error('PROTECTED');
  await git(dir, ['update-ref', '-d', `refs/heads/${name}`]);
}
export async function diff(dir, hash) {
  if (!/^[a-f0-9]{4,40}$/.test(hash)) throw new Error('BAD_HASH');
  return git(dir, ['show', ...DIFF, '--format=', '--stat', '--patch', '--diff-merges=first-parent', hash, '--']);
}
export async function compare(dir, b) {
  if (!await head(dir) || !await head(dir, b)) throw new Error('NO_BRANCH');
  return git(dir, ['diff', ...DIFF, '--stat', '--patch', `refs/heads/main...refs/heads/${b}`, '--']);
}
export async function commits(dir, b = 'main', file = '') {
  if (!await head(dir, b)) return [];
  const out = await git(dir, ['log', '-n', '50', '--format=%h%x1f%an%x1f%aI%x1f%s%x1e', `refs/heads/${b}`, '--', ...(file ? [file] : [])]);
  return out.split('\x1e').map(s => s.trim()).filter(Boolean).map(s => {
    const [hash, author, date, message] = s.split('\x1f');
    return { hash, author, date, message };
  });
}
// Çalışma klasörü olmadan gerçek commit (geçici index ile)
export async function commitFile(dir, file, content, message, user, b = 'main') {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'rh-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index'), GIT_AUTHOR_NAME: user,
    GIT_COMMITTER_NAME: user, GIT_AUTHOR_EMAIL: `${user}@local`, GIT_COMMITTER_EMAIL: `${user}@local` };
  const run = async (args, input) => (await git(dir, args, { env, input })).trim();
  // Yol bir kalıp ya da klasör değil, tam olarak tek bir dosya olmalı
  const entry = async p => (await run(['--literal-pathspecs', 'ls-files', '-s', '-z', '--', p])).split('\0')
    .map(l => /^(\d+) ([a-f0-9]+) 0\t([\s\S]*)$/.exec(l)).find(m => m?.[3] === p);
  try {
    const parent = await head(dir, b);
    if (!parent && b !== 'main') throw new Error('NO_BRANCH');
    if (parent) await run(['read-tree', parent]);
    if (content?.from) {
      const [, mode, sha] = await entry(content.from) ?? [];
      if (!sha || await entry(file)) throw new Error('BAD_RENAME');
      await run(['update-index', '--add', '--cacheinfo', `${mode},${sha},${file}`]);
      await run(['update-index', '--index-info'], `0 ${'0'.repeat(40)}\t${content.from}\n`);
    } else if (content === null) {
      if (!await entry(file)) throw new Error('NO_FILE');
      await run(['update-index', '--index-info'], `0 ${'0'.repeat(40)}\t${file}\n`);
    } else {
      const sha = await run(['hash-object', '-w', '--stdin'], content);
      const mode = (await entry(file))?.[1] === '100755' ? '100755' : '100644';
      await run(['update-index', '--add', '--cacheinfo', `${mode},${sha},${file}`]);
    }
    const t = await run(['write-tree']);
    const c = await run(['commit-tree', t, ...(parent ? ['-p', parent] : []), '-m', message]);
    await run(['update-ref', `refs/heads/${b}`, c, parent ?? '0'.repeat(40)]);
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
// Çakışma varsa merge-tree hata verir ve main değişmez
// expected verilirse tam o commit birleştirilir (onaydan sonra eklenen commit sızamaz)
export async function merge(dir, b, message, user, expected) {
  const [main, other] = [await head(dir), expected ?? await head(dir, b)];
  if (!main || !other) throw new Error('NO_BRANCH');
  if (await git(dir, ['merge-base', '--is-ancestor', other, main]).then(() => true, () => false)) throw new Error('NOTHING');
  const t = (await git(dir, ['merge-tree', '--write-tree', main, other])).split('\n')[0];
  const env = { GIT_AUTHOR_NAME: user, GIT_COMMITTER_NAME: user,
    GIT_AUTHOR_EMAIL: `${user}@local`, GIT_COMMITTER_EMAIL: `${user}@local` };
  const c = (await git(dir, ['commit-tree', t, '-p', main, '-p', other, '-m', message], { env })).trim();
  await git(dir, ['update-ref', 'refs/heads/main', c, main]);
  return c;
}
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const hasTag = async (dir, t) => TAG.test(t) && git(dir, ['show-ref', '--verify', '-q', `refs/tags/${t}`]).then(() => true, () => false);
export const tags = async dir => (await git(dir, ['for-each-ref', '--sort=-creatordate', '--format=%(refname:lstrip=2)', 'refs/tags'])).split('\n').filter(Boolean);
export async function createTag(dir, t, b) {
  const sha = await head(dir, b);
  if (!sha || !TAG.test(t)) throw new Error('BAD_TAG');
  await git(dir, ['update-ref', `refs/tags/${t}`, sha, '0'.repeat(40)]);
}
export async function deleteTag(dir, t) {
  if (!await hasTag(dir, t)) throw new Error('NO_TAG');
  await git(dir, ['update-ref', '-d', `refs/tags/${t}`]);
}
export async function archive(dir, t) {
  if (!await hasTag(dir, t)) throw new Error('NO_TAG');
  return new Promise((ok, fail) => execFile('git', ['--git-dir', dir, 'archive', '--format=zip', `refs/tags/${t}`],
    { encoding: 'buffer', maxBuffer: 5e7 }, (e, out) => e ? fail(e) : ok(out)));
}
const LANGS = { js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', py: 'Python', java: 'Java', c: 'C', cpp: 'C++', cs: 'C#', html: 'HTML', css: 'CSS', php: 'PHP', go: 'Go', rs: 'Rust', sql: 'SQL' };
export async function languages(dir) {
  if (!await head(dir)) return [];
  const size = {};
  // Çok büyük depolarda dil çubuğu atlanır; sayfa yine açılır
  const list = await git(dir, ['ls-tree', '-r', '-l', '-z', 'refs/heads/main'], { maxBuffer: 6.4e7 }).catch(() => '');
  for (const l of list.split('\0').filter(Boolean)) {
    const [meta, name] = l.split('\t'), lang = LANGS[name.split('.').pop()];
    if (lang) size[lang] = (size[lang] ?? 0) + Number(meta.trim().split(/\s+/)[3]);
  }
  const total = Object.values(size).reduce((a, b) => a + b, 0);
  return total ? Object.entries(size).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, pct: Math.round(n * 100 / total) })) : [];
}
