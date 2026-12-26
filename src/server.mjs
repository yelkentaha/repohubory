import http from 'node:http';
import { readFile, mkdir, rm } from 'node:fs/promises';
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './db.mjs';
import { createLimiter } from './limiter.mjs';
import { IGNORE, mit } from './templates.mjs';
import { languages } from './browse.mjs';
import { createRepo, forkRepo, repoPath, gitHttp } from './git.mjs';
import { tree, blob, commits, commitFile, branches, createBranch, deleteBranch, diff, compare, merge, head, tags, createTag, deleteTag, archive } from './browse.mjs';

const kdf = promisify(scrypt);
const sha = s => createHash('sha256').update(s).digest('hex');
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const fail = (code, error) => { throw Object.assign(new Error(), { status: code, error }); };

export async function createServer(data) {
  await mkdir(data, { recursive: true });
  const root = path.join(data, 'repositories');
  const db = openDatabase(path.join(data, 'app.db'));
  const q = (sql, ...a) => db.prepare(sql).get(...a);
  const limit = createLimiter();
  const trustProxy = process.env.TRUST_PROXY === '1';
  const clientIp = req => (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  const host = process.env.PUBLIC_HOST;
  const signups = !host || process.env.ALLOW_SIGNUP === '1';
  const secure = host ? '; Secure' : '';
  const orgAdmin = (org, u) => !!u && !!q("SELECT 1 FROM org_members WHERE org=? AND user=? AND role='admin'", org, u.id);
  const isOwner = (r, u) => !!u && (r.owner === u.id || orgAdmin(r.owner, u));
  const role = (r, u) => !u ? null : isOwner(r, u) ? 'owner' : q('SELECT role FROM access WHERE repo=? AND user=? ORDER BY role', r.id, u.id)?.role ?? null;
  const canWrite = (r, u) => ['owner', 'developer'].includes(role(r, u));
  const protection = r => q('SELECT approval FROM protection WHERE repo=?', r.id);
  const visible = '(r.private=0 OR r.owner=? OR EXISTS(SELECT 1 FROM access m WHERE m.repo=r.id AND m.user=?))';
  const log = (u, repo, kind) => db.prepare('INSERT INTO events(user,repo,kind,at) VALUES(?,?,?,date())').run(u.id, repo, kind);
  const notify = (to, actor, kind, link) => to !== actor.id && !q('SELECT 1 FROM mutes WHERE user=? AND kind=?', to, kind) && db.prepare('INSERT INTO notices(user,actor,kind,link) VALUES(?,?,?,?)').run(to, actor.name, kind, link);

  const notifyOwners = (r, actor, kind, link) => {
    const admins = db.prepare("SELECT user FROM org_members WHERE org=? AND role='admin'").all(r.owner);
    for (const id of admins.length ? admins.map(x => x.user) : [r.owner]) notify(id, actor, kind, link);
  };

  const check = (req, name, password) => limit(clientIp(req), String(name), async () => {
    const u = q('SELECT * FROM users WHERE name=?', String(name));
    const h = await kdf(String(password), u?.salt ?? 'x', 64);
    return u && timingSafeEqual(h, Buffer.from(u.hash, 'hex')) ? u : null;
  });
  const sessionToken = req => /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  const session = req => {
    const token = sessionToken(req);
    return token ? q('SELECT u.* FROM users u JOIN sessions s ON s.user=u.id WHERE s.token=? AND s.expires>?', sha(token), Date.now()) : undefined;
  };
  const find = (owner, name, user) => {
    const r = q('SELECT r.* FROM repos r JOIN users u ON u.id=r.owner WHERE u.name=? AND r.name=?', owner, name);
    if (!r || (r.private && !role(r, user))) fail(404);
    return r;
  };
  const json = async req => {
    if (!req.headers['content-type']?.startsWith('application/json')) fail(415);
    const parts = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1e6) fail(413); parts.push(c); }
    try { return JSON.parse(Buffer.concat(parts)) ?? {}; } catch { fail(400); }
  };

  const server = http.createServer(async (req, res) => {
    const send = (code, body = {}, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers });
      res.end(JSON.stringify(body));
    };
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    if (host) res.setHeader('strict-transport-security', 'max-age=31536000');
    if (req.url.startsWith('/api/')) res.setHeader('cache-control', 'no-store');
    try {
      if (host ? req.headers.host !== host : !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return send(403);
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname, m = req.method;

      const g = p.match(/^\/git\/([a-z0-9_-]+)\/([a-z0-9_-]+)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/);
      if (g) {
        const [, owner, name, rest] = g;
        const [user, ...pw] = Buffer.from(req.headers.authorization?.split(' ')[1] ?? '', 'base64').toString().split(':');
        const who = user ? await check(req, user, pw.join(':')) : null;
        const r = q('SELECT r.* FROM repos r JOIN users u ON u.id=r.owner WHERE u.name=? AND r.name=?', owner, name);
        const write = rest === 'git-receive-pack' || url.searchParams.get('service') === 'git-receive-pack';
        if (!r || (write && !canWrite(r, who)) || (r.private && !role(r, who))) {
          if (!who) return send(401, {}, { 'www-authenticate': 'Basic realm="RepoHubory"' });
          return send(404);
        }
        return await gitHttp(root, `r${r.id}`, rest, url.search.slice(1), req, res, !!protection(r) && !!await head(repoPath(root, `r${r.id}`)));
      }

      const lang = /^\/(languages|[a-z]{2}(-[A-Z]{2})?)\.json$/.exec(p);
      const files = { '/': ['index.html', 'text/html'], ...(lang && { [p]: [`${lang[1]}.json`, 'application/json'] }) };
      if (m === 'GET' && files[p]) {
        const page = await readFile(new URL('../public/' + files[p][0], import.meta.url)).catch(() => fail(404));
        res.writeHead(200, { 'content-type': files[p][1] + '; charset=utf-8' });
        return res.end(page);
      }
      const av = m === 'GET' && p.match(/^\/avatar\/([a-z0-9_-]+)$/);
      if (av) {
        const a = q('SELECT a.type, a.data FROM avatars a JOIN users u ON u.id=a.user WHERE u.name=?', av[1]) ?? fail(404);
        res.writeHead(200, { 'content-type': a.type, 'x-content-type-options': 'nosniff' });
        return res.end(a.data);
      }
      if (m === 'GET' && p.startsWith('/vs/')) {
        const base = path.resolve(import.meta.dirname, '../node_modules/monaco-editor/min/vs'), file = path.resolve(base, p.slice(4));
        if (!file.startsWith(base + path.sep)) fail(404);
        const body = await readFile(file).catch(() => fail(404));
        res.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf' }[path.extname(file)] ?? 'application/octet-stream' });
        return res.end(body);
      }
      const user = session(req);

      if (m === 'POST' && (p === '/api/register' || p === '/api/login')) {
        const { name, password } = await json(req);
        if (!NAME.test(name ?? '') || String(password ?? '').length < 8) fail(400);
        if (p === '/api/register') {
          if (!signups) fail(403);
          const salt = randomBytes(16).toString('hex');
          const h = (await kdf(String(password), salt, 64)).toString('hex');
          if (q('SELECT 1 FROM users WHERE name=?', name)) fail(409);
          db.prepare('INSERT INTO users(name,salt,hash) VALUES(?,?,?)').run(name, salt, h);
        }
        const u = await check(req, name, password) ?? fail(401);
        const token = randomBytes(32).toString('hex');
        db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(token), u.id, Date.now() + 6048e5);
        return send(200, {}, { 'set-cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}` });
      }
      if (p === '/api/logout' && m === 'POST') {
        await json(req);
        if (user) db.prepare('DELETE FROM sessions WHERE token=?').run(sha(sessionToken(req)));
        return send(200, {}, { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
      }
      if (p === '/api/me') return send(200, { name: user?.name ?? null });
      if (p === '/api/repos' && m === 'GET')
        return send(200, db.prepare('SELECT u.name owner, r.name, r.private, (SELECT COUNT(*) FROM stars s WHERE s.repo=r.id) stars FROM repos r JOIN users u ON u.id=r.owner WHERE ' + visible + ' ORDER BY r.id DESC').all(user?.id ?? 0, user?.id ?? 0));
      if (p === '/api/repos' && m === 'POST') {
        if (!user) fail(401);
        const { name, private: priv, readme, org, ignore, license } = await json(req);
        const target = org ? q('SELECT u.id FROM users u JOIN orgs o ON o.id=u.id WHERE u.name=?', String(org)) ?? fail(404) : user;
        if (org && !orgAdmin(target.id, user)) fail(403);
        if (!NAME.test(name ?? '')) fail(400);
        if (q('SELECT 1 FROM repos WHERE owner=? AND name=?', target.id, name)) fail(409);
        const { lastInsertRowid: id } = db.prepare('INSERT INTO repos(owner,name,private) VALUES(?,?,?)').run(target.id, name, priv ? 1 : 0);
        try {
          await createRepo(root, `r${id}`);
          if (readme) await commitFile(repoPath(root, `r${id}`), 'README.md', `# ${name}\n`, 'Initial commit', user.name);
          if (Object.hasOwn(IGNORE, ignore)) await commitFile(repoPath(root, `r${id}`), '.gitignore', IGNORE[ignore], 'Add .gitignore', user.name);
          if (license === 'mit') await commitFile(repoPath(root, `r${id}`), 'LICENSE', mit(String(org || user.name)), 'Add license', user.name);
        }
        catch (e) {
          db.prepare('DELETE FROM repos WHERE id=?').run(id);
          // EXISTS: klasör bizden önce vardı, içindeki veriye dokunma
          if (e.message !== 'EXISTS') await rm(repoPath(root, `r${id}`), { recursive: true, force: true });
          throw e;
        }
        log(user, id, 'repo');
        return send(201);
      }
      if (p === '/api/inbox' && m === 'GET') {
        if (!user) fail(401);
        const rows = db.prepare('SELECT actor,kind,link,seen FROM notices WHERE user=? ORDER BY id DESC LIMIT 50').all(user.id);
        db.prepare('UPDATE notices SET seen=1 WHERE user=?').run(user.id);
        return send(200, rows);
      }
      if (p === '/api/password' && m === 'POST') {
        const b = await json(req);
        if (!user || String(b.password ?? '').length < 8 || !await check(req, user.name, b.old)) fail(400);
        const salt = randomBytes(16).toString('hex');
        db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, (await kdf(String(b.password), salt, 64)).toString('hex'), user.id);
        db.prepare('DELETE FROM sessions WHERE user=?').run(user.id);
        return send(200);
      }
      if (p === '/api/avatar' && m === 'POST') {
        if (!user) fail(401);
        const data = Buffer.from(String((await json(req)).data ?? ''), 'base64');
        const type = data.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png' : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : null;
        if (!type || data.length > 2e5) fail(400);
        db.prepare('INSERT OR REPLACE INTO avatars VALUES(?,?,?)').run(user.id, type, data);
        return send(200);
      }
      if (p === '/api/mutes') {
        if (!user) fail(401);
        if (m === 'POST') {
          const kind = String((await json(req)).kind);
          if (!db.prepare('DELETE FROM mutes WHERE user=? AND kind=?').run(user.id, kind).changes)
            db.prepare('INSERT INTO mutes VALUES(?,?)').run(user.id, kind.slice(0, 20));
        }
        return send(200, db.prepare('SELECT kind FROM mutes WHERE user=?').all(user.id).map(x => x.kind));
      }
      if (p === '/api/teams') {
        if (!user) fail(401);
        if (m === 'POST') {
          const b = await json(req), who = q('SELECT id FROM users WHERE name=?', String(b.member)) ?? fail(404);
          if (!NAME.test(b.name ?? '')) fail(400);
          db.prepare('INSERT OR IGNORE INTO teams(owner,name) VALUES(?,?)').run(user.id, b.name);
          const t = q('SELECT id FROM teams WHERE owner=? AND name=?', user.id, b.name);
          if (!db.prepare('DELETE FROM team_members WHERE team=? AND user=?').run(t.id, who.id).changes)
            db.prepare('INSERT INTO team_members VALUES(?,?)').run(t.id, who.id);
        }
        return send(200, db.prepare('SELECT t.name, u.name member FROM teams t JOIN team_members x ON x.team=t.id JOIN users u ON u.id=x.user WHERE t.owner=?').all(user.id));
      }
      if (p === '/api/unread') return send(200, { n: q('SELECT COUNT(*) n FROM notices WHERE user=? AND seen=0', user?.id ?? 0).n });
      if (p === '/api/feed' && m === 'GET') {
        const me = user?.id ?? 0;
        return send(200, db.prepare('SELECT a.name actor, e.kind, u.name owner, r.name FROM events e JOIN follows f ON f.target=e.user AND f.user=? JOIN users a ON a.id=e.user JOIN repos r ON r.id=e.repo JOIN users u ON u.id=r.owner WHERE ' + visible + ' ORDER BY e.id DESC LIMIT 10').all(me, me, me));
      }
      if (p === '/api/search' && m === 'GET') {
        const me = user?.id ?? 0, term = (url.searchParams.get('q') ?? '').slice(0, 50);
        if (term.length < 2) return send(200, { users: [], issues: [] });
        return send(200, { users: db.prepare('SELECT name FROM users WHERE instr(name, ?) LIMIT 10').all(term.toLowerCase()),
          issues: db.prepare('SELECT i.id, i.title, u.name owner, r.name FROM issues i JOIN repos r ON r.id=i.repo JOIN users u ON u.id=r.owner WHERE instr(lower(i.title), lower(?)) AND ' + visible + ' LIMIT 10').all(term, me, me) });
      }
      if (p === '/api/bio' && m === 'POST') {
        if (!user) fail(401);
        const b = await json(req);
        db.prepare('INSERT OR REPLACE INTO profiles VALUES(?,?)').run(user.id, String(b.bio ?? '').slice(0, 300));
        return send(200);
      }
      if (p === '/api/orgs' && m === 'POST') {
        if (!user) fail(401);
        const { name } = await json(req);
        if (!NAME.test(name ?? '')) fail(400);
        if (q('SELECT 1 FROM users WHERE name=?', name)) fail(409);
        const { lastInsertRowid: id } = db.prepare('INSERT INTO users(name,salt,hash) VALUES(?,?,?)').run(name, randomBytes(16).toString('hex'), randomBytes(64).toString('hex'));
        db.prepare('INSERT INTO orgs VALUES(?)').run(id);
        db.prepare("INSERT INTO org_members VALUES(?,?,'admin')").run(id, user.id);
        return send(201);
      }
      const og = p.match(/^\/api\/orgs\/([a-z0-9_-]+)$/);
      if (og) {
        const org = q('SELECT u.id FROM users u JOIN orgs o ON o.id=u.id WHERE u.name=?', og[1]);
        if (!org) return m === 'GET' ? send(200, { org: false }) : send(404);
        if (m === 'POST') {
          if (!orgAdmin(org.id, user)) fail(403);
          const b = await json(req), who = q('SELECT id FROM users WHERE name=? AND id NOT IN (SELECT id FROM orgs)', String(b.name)) ?? fail(404);
          if (who.id === user.id || !['admin', 'member', 'remove'].includes(b.role)) fail(400);
          db.prepare('DELETE FROM org_members WHERE org=? AND user=?').run(org.id, who.id);
          if (b.role !== 'remove') db.prepare('INSERT INTO org_members VALUES(?,?,?)').run(org.id, who.id, b.role);
        }
        return send(200, { org: true, admin: orgAdmin(org.id, user), members: db.prepare('SELECT u.name, o.role FROM org_members o JOIN users u ON u.id=o.user WHERE o.org=?').all(org.id) });
      }
      const prof = p.match(/^\/api\/users\/([a-z0-9_-]+)$/);
      if (prof) {
        const who = q('SELECT id,name FROM users WHERE name=?', prof[1]) ?? fail(404), me = user?.id ?? 0;
        if (m === 'POST') {
          if (!user || who.id === me) fail(400);
          await json(req);
          if (!db.prepare('DELETE FROM follows WHERE user=? AND target=?').run(me, who.id).changes) {
            db.prepare('INSERT INTO follows VALUES(?,?)').run(me, who.id);
            notify(who.id, user, 'follow', user.name);
          }
        }
        return send(200, { bio: q('SELECT bio FROM profiles WHERE user=?', who.id)?.bio ?? '',
          days: db.prepare('SELECT e.at, COUNT(*) n FROM events e JOIN repos r ON r.id=e.repo WHERE e.user=? AND e.at IS NOT NULL AND ' + visible + ' GROUP BY e.at').all(who.id, me, me), followers: q('SELECT COUNT(*) n FROM follows WHERE target=?', who.id).n,
          following: !!q('SELECT 1 FROM follows WHERE user=? AND target=?', me, who.id),
          events: db.prepare('SELECT e.kind, u.name owner, r.name FROM events e JOIN repos r ON r.id=e.repo JOIN users u ON u.id=r.owner WHERE e.user=? AND ' + visible + ' ORDER BY e.id DESC LIMIT 20').all(who.id, me, me) });
      }
      const a = p.match(/^\/api\/repos\/([a-z0-9_-]+)\/([a-z0-9_-]+)\/(tree|blob|commits|file|branches|diff|compare|pulls|issues|social|star|fork|releases|archive|members|delete|settings)$/);
      if (a) {
        const r = find(a[1], a[2], user), dir = repoPath(root, `r${r.id}`), file = url.searchParams.get('path') ?? '';
        const ref = url.searchParams.get('ref') || 'main';
        if (m === 'GET' && a[3] === 'social') {
          const from = q('SELECT u.name owner, p.name, p.private, p.owner id FROM forks f JOIN repos p ON p.id=f.parent JOIN users u ON u.id=p.owner WHERE f.repo=?', r.id);
          return send(200, { stars: q('SELECT COUNT(*) n FROM stars WHERE repo=?', r.id).n,
            starred: !!q('SELECT 1 FROM stars WHERE repo=? AND user=?', r.id, user?.id ?? 0),
            write: canWrite(r, user), admin: isOwner(r, user), private: !!r.private, description: q('SELECT description FROM repo_info WHERE repo=?', r.id)?.description ?? '', protected: !!protection(r), approval: !!protection(r)?.approval, locked: !!q('SELECT 1 FROM fork_locks WHERE repo=?', r.id), languages: await languages(dir), parent: from && (!from.private || from.id === user?.id) ? `${from.owner}/${from.name}` : null });
        }
        if (m === 'POST' && (a[3] === 'star' || a[3] === 'fork')) {
          if (!user) fail(401);
          await json(req);
          if (a[3] === 'star') {
            if (!db.prepare('DELETE FROM stars WHERE user=? AND repo=?').run(user.id, r.id).changes)
              db.prepare('INSERT INTO stars VALUES(?,?)').run(user.id, r.id);
            return send(200);
          }
          if (r.owner === user.id) fail(400);
          if (q('SELECT 1 FROM repos WHERE owner=? AND name=?', user.id, r.name)) fail(409);
          const { lastInsertRowid: id } = db.prepare('INSERT INTO repos(owner,name,private) VALUES(?,?,?)').run(user.id, r.name, r.private);
          try { await forkRepo(root, `r${r.id}`, `r${id}`); }
          catch (e) { db.prepare('DELETE FROM repos WHERE id=?').run(id); throw e; }
          db.prepare('INSERT INTO forks VALUES(?,?)').run(id, r.id);
          const guard = q('SELECT guard FROM fork_locks WHERE repo=?', r.id)?.guard ?? (r.private ? r.owner : null);
          if (guard !== null) db.prepare('INSERT INTO fork_locks VALUES(?,?)').run(id, guard);
          return send(201, { owner: user.name, name: r.name });
        }
        if (m === 'GET' && a[3] === 'releases') {
          const info = tag => q('SELECT notes, pre FROM releases WHERE repo=? AND tag=?', r.id, tag);
          return send(200, (await tags(dir)).map(tag => ({ tag, ...info(tag) })));
        }
        if (m === 'GET' && a[3] === 'archive') {
          const zip = await archive(dir, url.searchParams.get('tag') ?? '').catch(() => fail(404));
          res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${a[2]}.zip"` });
          return res.end(zip);
        }
        if (m === 'POST' && a[3] === 'releases') {
          if (!isOwner(r, user)) fail(403);
          const b = await json(req), tag = String(b.tag ?? '');
          if (b.remove) await deleteTag(dir, tag).catch(() => fail(400));
          else await createTag(dir, tag, String(b.ref || 'main')).catch(() => fail(400));
          db.prepare('DELETE FROM releases WHERE repo=? AND tag=?').run(r.id, tag);
          if (!b.remove) db.prepare('INSERT INTO releases VALUES(?,?,?,?)').run(r.id, tag, String(b.notes ?? '').slice(0, 5000), b.private ? 1 : 0);
          return send(201);
        }
        if (m === 'POST' && a[3] === 'delete') {
          if (!isOwner(r, user)) fail(403);
          if ((await json(req)).confirm !== a[2]) fail(400);
          for (const sql of ['DELETE FROM line_comments WHERE pull IN (SELECT id FROM pulls WHERE repo=?)', 'DELETE FROM comments WHERE pull IN (SELECT id FROM pulls WHERE repo=?)', 'DELETE FROM reviews WHERE pull IN (SELECT id FROM pulls WHERE repo=?)',
            'DELETE FROM issue_comments WHERE issue IN (SELECT id FROM issues WHERE repo=?)', ...['pulls', 'issues', 'stars', 'members', 'team_repos', 'repo_info', 'releases', 'events', 'protection', 'fork_locks'].map(t => `DELETE FROM ${t} WHERE repo=?`)])
            db.prepare(sql).run(r.id);
          db.prepare('DELETE FROM forks WHERE repo=? OR parent=?').run(r.id, r.id);
          db.prepare('DELETE FROM repos WHERE id=?').run(r.id);
          await rm(dir, { recursive: true, force: true });
          return send(200);
        }
        if (m === 'POST' && a[3] === 'settings') {
          if (!isOwner(r, user)) fail(403);
          const b = await json(req);
          const lock = q('SELECT guard FROM fork_locks WHERE repo=?', r.id);
          if (!b.private && lock && !isOwner({ owner: lock.guard }, user)) fail(403, 'forklock');
          if (b.protect !== undefined) {
            db.prepare('DELETE FROM protection WHERE repo=?').run(r.id);
            if (b.protect) db.prepare('INSERT INTO protection VALUES(?,?)').run(r.id, b.approval ? 1 : 0);
          }
          db.prepare('UPDATE repos SET private=? WHERE id=?').run(b.private ? 1 : 0, r.id);
          db.prepare('INSERT OR REPLACE INTO repo_info VALUES(?,?)').run(r.id, String(b.description ?? '').slice(0, 300));
          return send(200);
        }
        if (a[3] === 'members') {
          if (!isOwner(r, user)) fail(403);
          if (m === 'POST') {
            const b = await json(req);
            if (b.team) {
              const t = q('SELECT id FROM teams WHERE owner=? AND name=?', user.id, String(b.team)) ?? fail(404);
              if (!['viewer', 'developer', 'remove'].includes(b.role)) fail(400);
              db.prepare('DELETE FROM team_repos WHERE repo=? AND team=?').run(r.id, t.id);
              if (b.role !== 'remove') db.prepare('INSERT INTO team_repos VALUES(?,?,?)').run(r.id, t.id, b.role);
              return send(200);
            }
            const who = q('SELECT id FROM users WHERE name=?', String(b.name)) ?? fail(404);
            if (who.id === user.id || !['viewer', 'developer', 'remove'].includes(b.role)) fail(400);
            db.prepare('DELETE FROM members WHERE repo=? AND user=?').run(r.id, who.id);
            if (b.role !== 'remove') { db.prepare('INSERT INTO members VALUES(?,?,?)').run(r.id, who.id, b.role); notify(who.id, user, 'member', `${a[1]}/${a[2]}`); }
          }
          return send(200, db.prepare('SELECT u.name, m.role FROM members m JOIN users u ON u.id=m.user WHERE m.repo=?').all(r.id));
        }
        if (a[3] === 'issues') {
          const one = id => q('SELECT i.*, u.name by FROM issues i JOIN users u ON u.id=i.author WHERE i.id=? AND i.repo=?', Number(id) || 0, r.id) ?? fail(404);
          if (m === 'GET') {
            if (!url.searchParams.has('id')) return send(200, db.prepare('SELECT id,title,labels,state FROM issues WHERE repo=? ORDER BY id DESC').all(r.id));
            const i = one(url.searchParams.get('id'));
            return send(200, { ...i, comments: db.prepare('SELECT u.name by, c.body FROM issue_comments c JOIN users u ON u.id=c.author WHERE c.issue=? ORDER BY c.id').all(i.id) });
          }
          if (!user) fail(401);
          const b = await json(req), text = String(b.text ?? '').trim().slice(0, 5000);
          if (!b.action) {
            const title = String(b.title ?? '').trim().slice(0, 200);
            if (!title) fail(400);
            db.prepare('INSERT INTO issues(repo,author,title,body) VALUES(?,?,?,?)').run(r.id, user.id, title, text);
            log(user, r.id, 'issue'); notifyOwners(r, user, 'issue', `${a[1]}/${a[2]}`);
            return send(201);
          }
          const i = one(b.id), owner = isOwner(r, user);
          if (b.action === 'comment') {
            if (!text) fail(400);
            db.prepare('INSERT INTO issue_comments(issue,author,body) VALUES(?,?,?)').run(i.id, user.id, text);
            notify(i.author, user, 'comment', `${a[1]}/${a[2]}`);
          } else if (b.action === 'labels') {
            if (!owner) fail(403);
            db.prepare('UPDATE issues SET labels=? WHERE id=?').run(text.slice(0, 200), i.id);
          } else if (b.action === 'edit') {
            if (!owner && i.author !== user.id) fail(403);
            db.prepare('UPDATE issues SET body=? WHERE id=?').run(text, i.id);
          } else if (b.action === 'assignee' || b.action === 'milestone') {
            if (!canWrite(r, user)) fail(403);
            db.prepare(`UPDATE issues SET ${b.action}=? WHERE id=?`).run(text.slice(0, 64), i.id);
          } else if (b.action === 'close' || b.action === 'reopen') {
            if (!owner && i.author !== user.id) fail(403);
            db.prepare('UPDATE issues SET state=? WHERE id=?').run(b.action === 'close' ? 'closed' : 'open', i.id);
          } else fail(400);
          return send(201);
        }
        if (a[3] === 'pulls') {
          const one = id => q('SELECT p.*, u.name by FROM pulls p JOIN users u ON u.id=p.author WHERE p.id=? AND p.repo=?', Number(id) || 0, r.id) ?? fail(404);
          if (m === 'GET') {
            if (!url.searchParams.has('id')) return send(200, db.prepare('SELECT id,title,head,state FROM pulls WHERE repo=? ORDER BY id DESC').all(r.id));
            const pr = one(url.searchParams.get('id'));
            const changes = await (pr.merged ? diff(dir, pr.merged) : compare(dir, pr.head)).catch(() => '');
            return send(200, { ...pr, sha: await head(dir, pr.head), changes, lines: db.prepare('SELECT u.name by, c.at, c.body FROM line_comments c JOIN users u ON u.id=c.author WHERE c.pull=? ORDER BY c.id').all(pr.id), reviews: db.prepare('SELECT u.name by, v.verdict FROM reviews v JOIN users u ON u.id=v.user WHERE v.pull=?').all(pr.id), comments: db.prepare('SELECT u.name by, c.body FROM comments c JOIN users u ON u.id=c.author WHERE c.pull=? ORDER BY c.id').all(pr.id) });
          }
          if (!user) fail(401);
          const b = await json(req), text = String(b.text ?? '').trim().slice(0, 5000);
          if (!b.action) {
            if (!text || b.head === 'main' || !(await branches(dir)).includes(b.head)) fail(400);
            db.prepare('INSERT INTO pulls(repo,author,title,head) VALUES(?,?,?,?)').run(r.id, user.id, text, b.head);
            log(user, r.id, 'pr'); notifyOwners(r, user, 'pr', `${a[1]}/${a[2]}`);
            return send(201);
          }
          const pr = one(b.id);
          if (b.action === 'comment') {
            if (!text) fail(400);
            db.prepare('INSERT INTO comments(pull,author,body) VALUES(?,?,?)').run(pr.id, user.id, text);
            notify(pr.author, user, 'comment', `${a[1]}/${a[2]}`);
          } else if (b.action === 'line') {
            const at = String(b.at ?? '');
            if (!text || !at || at.length > 300) fail(400);
            db.prepare('INSERT INTO line_comments(pull,author,at,body) VALUES(?,?,?,?)').run(pr.id, user.id, at, text);
            notify(pr.author, user, 'comment', `${a[1]}/${a[2]}`);
          } else if (b.action === 'approve' || b.action === 'changes') {
            if (pr.state !== 'open' || pr.author === user.id || !canWrite(r, user)) fail(403);
            const sha = await head(dir, pr.head);
            if (b.sha && b.sha !== sha) fail(409, 'stale'); // incelenen commit artık en yenisi değil
            db.prepare('INSERT OR REPLACE INTO reviews(pull,user,verdict,sha) VALUES(?,?,?,?)').run(pr.id, user.id, b.action, sha);
            notify(pr.author, user, 'review', `${a[1]}/${a[2]}`);
          } else {
            if (pr.state !== 'open') fail(400);
            if (!canWrite(r, user) && !(b.action === 'close' && pr.author === user.id)) fail(403);
            if (b.action === 'merge') {
              if (q("SELECT 1 FROM reviews WHERE pull=? AND verdict='changes'", pr.id)) fail(423);
              const sha = await head(dir, pr.head);
              if (protection(r)?.approval && !db.prepare("SELECT user FROM reviews WHERE pull=? AND verdict='approve' AND sha=? AND user<>?")
                .all(pr.id, sha, pr.author).some(v => canWrite(r, { id: v.user }))) fail(423, 'approval');
              const hash = await merge(dir, pr.head, `Merge PR #${pr.id}: ${pr.title}`, user.name, sha).catch(() => fail(422));
              db.prepare("UPDATE pulls SET state='merged', merged=? WHERE id=?").run(hash, pr.id);
            } else if (b.action === 'close') db.prepare("UPDATE pulls SET state='closed' WHERE id=?").run(pr.id);
            else fail(400);
          }
          return send(201);
        }
        if (m === 'GET' && a[3] === 'branches') return send(200, await branches(dir));
        if (m === 'GET' && a[3] === 'diff') return send(200, { content: await diff(dir, url.searchParams.get('hash') ?? '').catch(() => fail(404)) });
        if (m === 'GET' && a[3] === 'compare') return send(200, { content: await compare(dir, ref).catch(() => fail(404)) });
        if (m === 'POST' && a[3] === 'branches') {
          if (!canWrite(r, user)) fail(403);
          const b = await json(req);
          await (b.remove ? deleteBranch(dir, String(b.name)) : createBranch(dir, String(b.name), String(b.from || 'main'))).catch(() => fail(400));
          return send(201);
        }
        if (m === 'GET' && a[3] === 'tree') return send(200, await tree(dir, file, ref).catch(() => fail(404)));
        if (m === 'GET' && a[3] === 'blob') return send(200, await blob(dir, file, ref).catch(() => fail(404)));
        if (m === 'GET' && a[3] === 'commits') return send(200, await commits(dir, ref, file));
        if (m === 'POST' && a[3] === 'file') {
          if (!canWrite(r, user)) fail(403);
          const b = await json(req);
          if (!b.path || !b.message || (!b.remove && !b.to && typeof b.content !== 'string')) fail(400);
          if (protection(r) && String(b.ref || 'main') === 'main' && await head(dir)) fail(423, 'protected');
          await commitFile(dir, String(b.to || b.path), b.to ? { from: String(b.path) } : b.remove ? null : b.base64 ? Buffer.from(b.content, 'base64') : b.content, String(b.message), user.name, String(b.ref || 'main')).catch(() => fail(400));
          log(user, r.id, 'commit');
          return send(201);
        }
      }
      send(404);
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) send(e.status ?? 500, e.error ? { error: e.error } : {});
    }
  });
  server.on('close', () => db.close());
  return server;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  (await createServer('storage')).listen(3000, process.env.HOST ?? '127.0.0.1', () => console.log('http://localhost:3000'));
