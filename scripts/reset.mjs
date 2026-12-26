// Parola sıfırlama (sunucu makinesinde): node scripts/reset.mjs kullanici yeni-parola
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes } from 'node:crypto';
const [name, password = ''] = process.argv.slice(2);
if (!name || password.length < 8) throw new Error('Kullanım: reset.mjs kullanici parola(en az 8)');
const db = new DatabaseSync('storage/app.db'), salt = randomBytes(16).toString('hex');
const u = db.prepare('SELECT id FROM users WHERE name=?').get(name);
if (!u) throw new Error('Kullanıcı yok');
db.prepare('UPDATE users SET salt=?, hash=? WHERE id=?').run(salt, scryptSync(password, salt, 64).toString('hex'), u.id);
db.prepare('DELETE FROM sessions WHERE user=?').run(u.id);
console.log('Parola değiştirildi.');
