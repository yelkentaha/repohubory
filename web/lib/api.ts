export async function api<T>(url: string, body?: object): Promise<T> {
  const r = await fetch('/api/' + url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
