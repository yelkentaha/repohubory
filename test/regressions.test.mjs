import test from 'node:test';
import assert from 'node:assert';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, chmod, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.mjs';
const run = promisify(execFile);
const tmpdir = () => mkdtemp(path.join(os.tmpdir(), 'rh-'));

async function start(t) {
  const data = await tmpdir();
  const s = (await createServer(data)).listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  const host = `127.0.0.1:${s.address().port}`;
  const call = (url, body, cookie = '') => fetch(`http://${host}/api/${url}`, { method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
  const signUp = async name => (await call('register', { name, password: 'parola123' })).headers.get('set-cookie').split(';')[0];
  return { data, host, call, signUp };
}

test('paralel parola denemeleri sınırı aşamaz', async t => {
  const { call, signUp } = await start(t);
  await signUp('ali');
  const codes = await Promise.all(Array.from({ length: 30 }, () => call('login', { name: 'ali', password: 'yanlis-parola' }).then(r => r.status)));
  assert.equal(codes.filter(c => c === 401).length, 10);
  assert.equal(codes.filter(c => c === 429).length, 20);
});

test('çıkış yalnızca o oturumu kapatır', async t => {
  const { call, signUp } = await start(t);
  const first = await signUp('ali');
  const second = (await call('login', { name: 'ali', password: 'parola123' })).headers.get('set-cookie').split(';')[0];
  await call('logout', {}, first);
  assert.equal((await (await call('me', null, first)).json()).name, null);
  assert.equal((await (await call('me', null, second)).json()).name, 'ali');
});

test('web düzenleme çalıştırılabilir biti korur; ikili dosya bozulmaz; kalıp silme reddedilir', async t => {
  const { host, call, signUp } = await start(t);
  const ali = await signUp('ali');
  await call('repos', { name: 'r', readme: true }, ali);
  const work = path.join(await tmpdir(), 'w');
  const git = (...a) => run('git', ['-C', work, '-c', 'user.name=a', '-c', 'user.email=a@a', ...a]);
  await run('git', ['clone', `http://ali:parola123@${host}/git/ali/r.git`, work]);
  await writeFile(path.join(work, 'run.sh'), '#!/bin/sh\n');
  await chmod(path.join(work, 'run.sh'), 0o755);
  await writeFile(path.join(work, 'a.bin'), Buffer.from([0, 255, 254, 1]));
  await git('add', '-A'); await git('commit', '-m', 'x'); await git('push', 'origin', 'HEAD:main');
  assert.equal((await call('repos/ali/r/file', { path: 'run.sh', content: '#!/bin/sh\necho 1\n', message: 'd' }, ali)).status, 201);
  await git('pull', '--ff-only');
  assert.match((await git('ls-files', '-s', 'run.sh')).stdout, /^100755/);
  assert.equal((await (await call('repos/ali/r/blob?path=a.bin', null, ali)).json()).binary, true);
  assert.equal((await call('repos/ali/r/file', { path: '*.sh', remove: true, message: 's' }, ali)).status, 400);
});

test('organizasyon deposundaki issue bildirimi yöneticilere gider', async t => {
  const { call, signUp } = await start(t);
  const ali = await signUp('ali'), eve = await signUp('eve');
  await call('orgs', { name: 'ekip' }, ali);
  await call('repos', { name: 'r', org: 'ekip' }, ali);
  await call('repos/ekip/r/issues', { title: 'x' }, eve);
  assert.ok((await (await call('inbox', null, ali)).json()).some(n => n.kind === 'issue'));
});

test('çok dosyalı depoda depo sayfası açılır', async t => {
  const { data, call, signUp } = await start(t);
  const ali = await signUp('ali');
  await call('repos', { name: 'buyuk' }, ali);
  let stream = 'commit refs/heads/main\ncommitter a <a@a> 0 +0000\ndata 1\nx\n';
  for (let i = 0; i < 25000; i++) stream += `M 100644 inline klasor/oldukca-uzun-bir-dosya-adi-${i}.js\ndata 1\nx\n`;
  execFileSync('git', ['--git-dir', path.join(data, 'repositories', 'r1.git'), 'fast-import', '--quiet'], { input: stream });
  assert.equal((await call('repos/ali/buyuk/social', null, ali)).status, 200);
});

test('güvenlik başlıkları', async t => {
  const { host } = await start(t);
  const r = await fetch(`http://${host}/`);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});
