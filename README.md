# RepoHubory
Gerekenler: Node.js 22.13+ ve Git. Önce `npm install` (Monaco editörü). Çalıştır: `npm run dev` → http://localhost:3000. Test: `npm test`.
Veriler `storage/` altında: `app.db` (SQLite) ve bare Git depoları.
Mimari: `src/server.mjs` (API, oturum, yetki), `src/git.mjs` (Git HTTP), `src/browse.mjs` (dosya/commit), `public/` (arayüz, çeviriler).
Güvenlik: scrypt, HttpOnly + SameSite çerez, giriş deneme sınırı. Varsayılan olarak yalnızca 127.0.0.1; internete açmadan önce `SECURITY.md` dosyasını okuyun.
Ortam değişkenleri: `HOST` (127.0.0.1), `PUBLIC_HOST` (yok), `ALLOW_SIGNUP` (PUBLIC_HOST varsa kapalı), `TRUST_PROXY` (kapalı; yalnızca ters vekil arkasında `1`).
Veritabanı: `src/db.mjs` sürümlü geçişleri açılışta çalıştırır; yükseltmeden önce `storage/app.db.bak-*` yedeği alınır.
Yedekleme: sunucuyu durdurup `storage/` klasörünün tamamını kopyalayın; geri yüklemek için aynı klasörü yerine koyun.
Diller: `public/<kod>.json`; yeni dil için dosyayı ekleyip `public/languages.json` listesine yazın.
`main` koruması: depo ayarlarından açılır (varsayılan kapalı).
Kalan işler: `ROADMAP.md`.
Parola sıfırlama: `node scripts/reset.mjs kullanici yeni-parola`

## Next.js arayüzü
Önce kökte `node src/server.mjs`, ikinci terminalde `cd web && npm install && npm run dev` → http://localhost:3001
