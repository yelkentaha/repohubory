'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../../../lib/api';

type Entry = { name: string; type: string };
type Commit = { hash: string; author: string; message: string; date: string };

export default function RepoPage() {
  const { owner, repo } = useParams<{ owner: string; repo: string }>();
  const base = `repos/${owner}/${repo}/`;
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<Entry[] | null>([]);
  const [text, setText] = useState('');
  const [commits, setCommits] = useState<Commit[]>([]);
  const [write, setWrite] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const q = '?path=' + encodeURIComponent(path);
    try {
      setWrite((await api<{ write: boolean }>(base + 'social')).write);
      try { setEntries(await api<Entry[]>(base + 'tree' + q)); setText(''); }
      catch { setText((await api<{ content: string }>(base + 'blob' + q)).content); setEntries(null); }
      setCommits(await api<Commit[]>(base + 'commits' + q));
      setError('');
    } catch { setError('Depo yüklenemedi.'); }
  }, [base, path]);
  useEffect(() => { void load(); }, [load]);

  const commit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    try { await api(base + 'file', Object.fromEntries(new FormData(form))); if (entries) form.reset(); await load(); }
    catch { setError('Commit başarısız. Dosya yolunu kontrol et.'); }
  };

  return <main>
    <p><Link href="/">← Depolar</Link></p>
    <h1><button onClick={() => setPath('')}>{owner} / {repo}</button> {path}</h1>
    {error && <p role="alert">{error}</p>}
    {entries
      ? <ul>{entries.map(f => <li key={f.name}><button onClick={() => setPath(path ? `${path}/${f.name}` : f.name)}>{f.type === 'tree' ? '📁' : '📄'} {f.name}</button></li>)}</ul>
      : <pre style={{ overflow: 'auto', border: '1px solid', padding: 12 }}>{text}</pre>}
    {write && <form key={entries ? 'new' : path + text} onSubmit={commit} style={{ display: 'grid', gap: 8 }}>
      <input name="path" placeholder="Dosya yolu" defaultValue={entries ? '' : path} required />
      <textarea name="content" placeholder="İçerik" rows={10} defaultValue={entries ? '' : text} />
      <input name="message" placeholder="Commit mesajı" required />
      <button>Commit et</button>
    </form>}
    <h2>Commit geçmişi</h2>
    <ul>{commits.map(c => <li key={c.hash}><code>{c.hash}</code> {c.message} · {c.author} · {new Date(c.date).toLocaleString('tr')}</li>)}</ul>
  </main>;
}
