// Sürümlü şema geçişleri (PRAGMA user_version). Yayımlanmış bir geçişi değiştirmeyin; sona yenisini ekleyin.
import { DatabaseSync } from 'node:sqlite';

const addColumn = (db, table, column, type) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column))
    db.exec(`ALTER TABLE ${table} ADD ${column} ${type}`);
};

export const MIGRATIONS = [
  // 1: temel şema (sürümsüz eski veritabanlarında da güvenle çalışır)
  db => {
    db.exec(`
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS repos(id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, private INTEGER NOT NULL, UNIQUE(owner,name));
  CREATE TABLE IF NOT EXISTS pulls(id INTEGER PRIMARY KEY, repo INTEGER NOT NULL REFERENCES repos(id), author INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, head TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', merged TEXT);
  CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, pull INTEGER NOT NULL REFERENCES pulls(id), author INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS issues(id INTEGER PRIMARY KEY, repo INTEGER NOT NULL REFERENCES repos(id), author INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL, labels TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open');
  CREATE TABLE IF NOT EXISTS issue_comments(id INTEGER PRIMARY KEY, issue INTEGER NOT NULL REFERENCES issues(id), author INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS stars(user INTEGER NOT NULL REFERENCES users(id), repo INTEGER NOT NULL REFERENCES repos(id), PRIMARY KEY(user,repo));
  CREATE TABLE IF NOT EXISTS forks(repo INTEGER PRIMARY KEY REFERENCES repos(id), parent INTEGER NOT NULL REFERENCES repos(id));
  CREATE TABLE IF NOT EXISTS releases(repo INTEGER NOT NULL REFERENCES repos(id), tag TEXT NOT NULL, notes TEXT NOT NULL, pre INTEGER NOT NULL, PRIMARY KEY(repo,tag));
  CREATE TABLE IF NOT EXISTS members(repo INTEGER NOT NULL, user INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY(repo,user));
  CREATE TABLE IF NOT EXISTS follows(user INTEGER NOT NULL, target INTEGER NOT NULL, PRIMARY KEY(user,target));
  CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, user INTEGER NOT NULL, repo INTEGER NOT NULL, kind TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY, user INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, link TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS reviews(pull INTEGER NOT NULL, user INTEGER NOT NULL, verdict TEXT NOT NULL, PRIMARY KEY(pull,user));
  CREATE TABLE IF NOT EXISTS profiles(user INTEGER PRIMARY KEY, bio TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS avatars(user INTEGER PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS mutes(user INTEGER NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(user,kind));
  CREATE TABLE IF NOT EXISTS teams(id INTEGER PRIMARY KEY, owner INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(owner,name));
  CREATE TABLE IF NOT EXISTS team_members(team INTEGER NOT NULL, user INTEGER NOT NULL, PRIMARY KEY(team,user));
  CREATE TABLE IF NOT EXISTS team_repos(repo INTEGER NOT NULL, team INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY(repo,team));
  CREATE TABLE IF NOT EXISTS line_comments(id INTEGER PRIMARY KEY, pull INTEGER NOT NULL, author INTEGER NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS repo_info(repo INTEGER PRIMARY KEY, description TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS orgs(id INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS org_members(org INTEGER NOT NULL, user INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY(org,user));
  DROP VIEW IF EXISTS access;
  CREATE VIEW access AS SELECT r.id repo, o.user, 'developer' role FROM repos r JOIN org_members o ON o.org=r.owner
    UNION ALL SELECT repo,user,role FROM members
    UNION ALL SELECT g.repo,t.user,g.role FROM team_repos g JOIN team_members t ON t.team=g.team;`);
    addColumn(db, 'events', 'at', 'TEXT');
    addColumn(db, 'issues', 'assignee', "TEXT NOT NULL DEFAULT ''");
    addColumn(db, 'issues', 'milestone', "TEXT NOT NULL DEFAULT ''");
  },
  // 2: sık sorgular için dizinler
  db => db.exec(`
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user);
  CREATE INDEX IF NOT EXISTS pulls_repo ON pulls(repo);
  CREATE INDEX IF NOT EXISTS issues_repo ON issues(repo);
  CREATE INDEX IF NOT EXISTS comments_pull ON comments(pull);
  CREATE INDEX IF NOT EXISTS line_comments_pull ON line_comments(pull);
  CREATE INDEX IF NOT EXISTS issue_comments_issue ON issue_comments(issue);
  CREATE INDEX IF NOT EXISTS notices_user ON notices(user, seen);
  CREATE INDEX IF NOT EXISTS events_user ON events(user);
  CREATE INDEX IF NOT EXISTS stars_repo ON stars(repo);`),
  // 3: korumalı main, onayın hangi commit'e verildiği, özel fork kilidi
  db => {
    db.exec(`
    CREATE TABLE protection(repo INTEGER PRIMARY KEY REFERENCES repos(id), approval INTEGER NOT NULL);
    CREATE TABLE fork_locks(repo INTEGER PRIMARY KEY REFERENCES repos(id), guard INTEGER NOT NULL REFERENCES users(id));
    INSERT INTO fork_locks SELECT f.repo, p.owner FROM forks f JOIN repos p ON p.id=f.parent WHERE p.private=1;`);
    addColumn(db, 'reviews', 'sha', 'TEXT');
  },
];

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) { db.close(); throw new Error(`Veritabanı bu koddan yeni (sürüm ${version})`); }
  if (version === MIGRATIONS.length) return db;
  // Var olan veriyi değiştirmeden önce tutarlı bir yedek al
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get())
    db.prepare('VACUUM INTO ?').run(`${file}.bak-v${version}-${Date.now()}`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = version; i < MIGRATIONS.length; i++) MIGRATIONS[i](db);
    db.exec(`PRAGMA user_version=${MIGRATIONS.length}; COMMIT`);
  } catch (e) { db.exec('ROLLBACK'); db.close(); throw e; }
  return db;
}
