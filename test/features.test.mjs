import test from 'node:test';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.mjs';
const run = promisify(execFile);
const tmpdir = () => mkdtemp(path.join(os.tmpdir(), 'rh-'));

async function start(t) {
  const s = (await createServer(await tmpdir())).listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  const host = `127.0.0.1:${s.address().port}`;
  const call = (url, body, cookie = '') => fetch(`http://${host}/api/${url}`, { method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
  const signUp = async name => (await call('register', { name, password: 'parola123' })).headers.get('set-cookie').split(';')[0];
  return { host, call, signUp };
}

test('korumalı main: push ve web düzenleme reddedilir; onay en son commit için gerekir', async t => {
  const { host, call, signUp } = await start(t);
  const ali = await signUp('ali'), eve = await signUp('eve');
  await call('repos', { name: 'r', readme: true }, ali);
  await call('repos/ali/r/members', { name: 'eve', role: 'developer' }, ali);
  assert.equal((await call('repos/ali/r/settings', { protect: true, approval: true }, eve)).status, 403);
  assert.equal((await call('repos/ali/r/settings', { protect: true, approval: true }, ali)).status, 200);
  const work = path.join(await tmpdir(), 'w');
  const git = (...a) => run('git', ['-C', work, '-c', 'user.name=a', '-c', 'user.email=a@a', ...a]);
  await run('git', ['clone', `http://ali:parola123@${host}/git/ali/r.git`, work]);
  await git('commit', '--allow-empty', '-m', 'x');
  await assert.rejects(git('push', 'origin', 'HEAD:main'), /hidden ref/);
  await git('commit', '--amend', '--allow-empty', '-m', 'y');
  await assert.rejects(git('push', '--force', 'origin', 'HEAD:main'), /hidden ref/);
  await assert.rejects(git('push', 'origin', ':main'));
  await git('push', 'origin', 'HEAD:is');
  assert.equal((await (await call('repos/ali/r/commits', null, ali)).json()).length, 1); // main değişmedi
  const file = { path: 'a.txt', content: 'a', message: 'm' };
  assert.equal((await call('repos/ali/r/file', file, ali)).status, 423);
  assert.equal((await call('repos/ali/r/file', { ...file, ref: 'is' }, ali)).status, 201);
  const pulls = (body, who) => call('repos/ali/r/pulls', body, who);
  await pulls({ text: 'pr', head: 'is' }, ali);
  const merge = () => pulls({ id: 1, action: 'merge' }, ali);
  assert.equal((await (await merge()).json()).error, 'approval');
  const { sha } = await (await call('repos/ali/r/pulls?id=1', null, eve)).json();
  assert.equal((await pulls({ id: 1, action: 'approve', sha }, eve)).status, 201);
  await call('repos/ali/r/file', { ...file, content: 'b', ref: 'is' }, ali);
  assert.equal((await merge()).status, 423); // eski onay geçmez
  assert.equal((await pulls({ id: 1, action: 'approve', sha }, eve)).status, 409);
  await pulls({ id: 1, action: 'approve' }, eve);
  assert.equal((await merge()).status, 201);
  // koruma kapatılınca push yeniden serbest
  await call('repos/ali/r/settings', { protect: false }, ali);
  assert.equal((await call('repos/ali/r/file', file, ali)).status, 201);
});

test('özel deponun forku herkese açılamaz (fork zinciri dahil, asıl depo silinse bile)', async t => {
  const { call, signUp } = await start(t);
  const ali = await signUp('ali'), eve = await signUp('eve'), can = await signUp('can');
  await call('repos', { name: 'r', readme: true, private: true }, ali);
  await call('repos/ali/r/members', { name: 'eve', role: 'viewer' }, ali);
  assert.equal((await call('repos/ali/r/fork', {}, eve)).status, 201);
  assert.equal((await call('repos/eve/r/settings', { private: false }, eve)).status, 403);
  await call('repos/eve/r/members', { name: 'can', role: 'viewer' }, eve);
  await call('repos/eve/r/fork', {}, can);
  await call('repos/ali/r/delete', { confirm: 'r' }, ali);
  assert.equal((await call('repos/can/r/settings', { private: false }, can)).status, 403);
  assert.equal((await call('repos/eve/r/settings', { private: true, description: 'ok' }, eve)).status, 200);
});

test('tüm diller eksiksiz ve sunuluyor', async t => {
  const { host } = await start(t);
  const get = async c => (await fetch(`http://${host}/${c}.json`)).json();
  const list = await get('languages'), en = await get('en');
  assert.equal(list.length, 20);
  for (const { code } of list) {
    const d = await get(code);
    assert.deepEqual(Object.keys(d).sort(), Object.keys(en).sort(), code);
    assert.ok(Object.values(d).every(v => v.trim()), code);
  }
  assert.equal((await fetch(`http://${host}/xx.json`)).status, 404);
  // arayüzde kullanılan her T.anahtar tanımlı olmalı
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const [, key] of html.matchAll(/\bT\.([A-Za-z_]\w*)/g)) assert.ok(key in en, key);
});
