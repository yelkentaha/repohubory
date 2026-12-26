'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '../lib/api';

type Repo = { owner: string; name: string; private: number; stars: number };

export default function Home() {
  const [me, setMe] = useState<string | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [error, setError] = useState('');

  const load = async () => {
    setMe((await api<{ name: string | null }>('me')).name);
    setRepos(await api<Repo[]>('repos'));
  };
  const run = (job: () => Promise<unknown>) => job().then(load).then(() => setError(''))
    .catch(() => setError('İşlem başarısız. Bilgileri ve API sunucusunu kontrol et.'));
  useEffect(() => { run(async () => {}); }, []);

  const submit = (url: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    run(() => api(url, Object.fromEntries(new FormData(form))).then(() => form.reset()));
  };

  return <main>
    <h1>RepoHubory</h1>
    {error && <p role="alert">{error}</p>}
    {me ? <>
      <p>{me} <button onClick={() => run(() => api('logout', {}))}>Çıkış</button></p>
      <form onSubmit={submit('repos')}><input name="name" placeholder="Depo adı" required /> <button>Depo oluştur</button></form>
    </> : <form onSubmit={submit('login')}>
      <input name="name" placeholder="Kullanıcı adı" required /> <input name="password" type="password" placeholder="Parola" required /> <button>Giriş yap</button>
    </form>}
    <ul>{repos.map(r => <li key={`${r.owner}/${r.name}`}>
      <Link href={`/${r.owner}/${r.name}`}>{r.owner}/{r.name}</Link> {r.private ? '🔒' : ''} ★ {r.stars}
    </li>)}</ul>
  </main>;
}
