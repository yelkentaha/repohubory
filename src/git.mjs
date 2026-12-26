import { execFile, spawn } from 'node:child_process';
import { mkdir, readdir, access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile); // kabuk yok: komut enjeksiyonu yok
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function repoPath(root, name) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('INVALID_NAME');
  return path.join(root, `${name}.git`);
}
export async function createRepo(root, name) {
  const dir = repoPath(root, name);
  await mkdir(root, { recursive: true });
  try { await mkdir(dir); } catch (e) { if (e.code === 'EEXIST') throw new Error('EXISTS'); throw e; }
  await run('git', ['init', '--bare', '--initial-branch=main', dir]);
}
export async function listRepos(root) {
  await mkdir(root, { recursive: true });
  return (await readdir(root)).filter(f => f.endsWith('.git')).map(f => f.slice(0, -4)).sort();
}
// Git Smart HTTP: isteği git http-backend'e (CGI) aktarır
export async function gitHttp(root, name, rest, query, req, res, protectMain) {
  await access(repoPath(root, name));
  const child = spawn('git', ['-c', 'http.receivepack=true', '-c', 'receive.maxInputSize=100m',
    // yalnızca güncelleme isteğinde gizlenir: git gizli ref'e yazmayı reddeder, ref listesinde main yine görünür
    ...(protectMain && rest === 'git-receive-pack' ? ['-c', 'receive.hideRefs=refs/heads/main'] : []), 'http-backend'], { env: { ...process.env,
    GIT_PROJECT_ROOT: path.resolve(root), GIT_HTTP_EXPORT_ALL: '1',
    PATH_INFO: `/${name}.git/${rest}`, QUERY_STRING: query, REQUEST_METHOD: req.method,
    CONTENT_TYPE: req.headers['content-type'] ?? '',
    CONTENT_LENGTH: req.headers['content-length'] ?? '',
    HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
    GIT_PROTOCOL: req.headers['git-protocol'] ?? '' } });
  req.pipe(child.stdin);
  child.stdin.on('error', () => {});
  child.on('error', e => console.error(e));
  res.on('close', () => { if (!res.writableFinished) child.kill(); });
  let head = Buffer.alloc(0), sent = false;
  const onHead = chunk => {
    head = Buffer.concat([head, chunk]);
    const i = head.indexOf('\r\n\r\n');
    if (i < 0) return;
    let status = 200; const headers = {};
    for (const line of head.subarray(0, i).toString().split('\r\n')) {
      const [k, ...v] = line.split(':');
      if (k === 'Status') status = parseInt(v.join(':'), 10); else headers[k] = v.join(':').trim();
    }
    res.writeHead(status, headers); res.write(head.subarray(i + 4)); sent = true;
    child.stdout.off('data', onHead);
    child.stdout.pipe(res, { end: false }); // geri basınç: yavaş istemcide bellek şişmez
  };
  child.stdout.on('data', onHead);
  child.stderr.pipe(process.stderr);
  child.on('close', () => { if (!sent) res.writeHead(500); res.end(); });
}
export const forkRepo = (root, from, to) =>
  run('git', ['clone', '--bare', '--no-hardlinks', repoPath(root, from), repoPath(root, to)]);
