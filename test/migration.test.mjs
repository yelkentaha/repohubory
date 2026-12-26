import test from 'node:test';
import assert from 'node:assert';
import { mkdtemp, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, MIGRATIONS } from '../src/db.mjs';

test('eski veritabanı yedeklenip veri kaybı olmadan yükseltilir; ikinci açılış bir şey yapmaz', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rh-')), file = path.join(dir, 'app.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE issues(id INTEGER PRIMARY KEY, repo INTEGER NOT NULL, author INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, labels TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open');
    INSERT INTO users VALUES(1,'ali','s','h'); INSERT INTO issues(repo,author,title,body) VALUES(1,1,'eski','x');`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(file);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
    assert.equal(db.prepare('SELECT name FROM users').get().name, 'ali');
    assert.equal(db.prepare('SELECT title, assignee FROM issues').get().title, 'eski');
    db.close();
  }
  assert.equal((await readdir(dir)).filter(f => f.includes('.bak-v0-')).length, 1);
});
