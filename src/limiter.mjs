// Giriş denemesi sınırı. Aynı IP'den gelen denemeler sıraya alınır; paralel istekler sayacı atlayamaz.
const WINDOW = 60000, PER_NAME = 10, PER_IP = 50;

export function createLimiter() {
  const fails = new Map(), queues = new Map();
  const count = key => { const f = fails.get(key); return f && f.until > Date.now() ? f.n : 0; };
  const add = key => {
    if (fails.size > 1000) for (const [k, f] of fails) if (f.until <= Date.now()) fails.delete(k);
    const f = count(key) ? fails.get(key) : { n: 0, until: Date.now() + WINDOW };
    f.n++; fails.set(key, f);
  };
  // verify() başarısızsa null döndürmeli; sınır aşıldıysa 429 fırlatılır
  return (ip, name, verify) => {
    const key = `${ip} ${name}`;
    const job = (queues.get(ip) ?? Promise.resolve()).then(async () => {
      if (count(key) >= PER_NAME || count(ip) >= PER_IP) throw Object.assign(new Error(), { status: 429 });
      const result = await verify();
      if (!result) { add(key); add(ip); }
      return result;
    });
    const tail = job.catch(() => {}).then(() => { if (queues.get(ip) === tail) queues.delete(ip); });
    queues.set(ip, tail);
    return job;
  };
}
