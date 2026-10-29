import { IconArrowDown, IconArrowUp, IconBrandYoutube, IconPlus, IconTrash } from '@tabler/icons-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../../api';
import { errorMessage } from '../../messages';
import { Field, IconButton, Notice, Panel } from '../../ui';

interface YoutubeSettings {
  youtubeEnabled: boolean;
  breakEveryVideos: number;
  breakMaxItems: number;
  youtubeTermsAcceptedAt: string | null;
}
interface Row { url: string; title: string }

const MAX_PLAYLISTS = 20;
const listUrl = (id: string) => `https://www.youtube.com/playlist?list=${id}`;

/**
 * YouTube mode (test phase): the TVs play the establishment's playlists in YouTube's own player and stop for an ad
 * break every few videos. The YouTube account signed in on the TV is the establishment's own.
 */
export function YoutubePanel() {
  const [settings, setSettings] = useState<YoutubeSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [every, setEvery] = useState(3);
  const [items, setItems] = useState(2);
  const [terms, setTerms] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api<{ partner: YoutubeSettings }>('/api/partner'),
      api<{ playlists: { playlistId: string; title: string }[] }>('/api/partner/youtube-playlists'),
    ])
      .then(([p, l]) => {
        setSettings(p.partner);
        setEnabled(p.partner.youtubeEnabled);
        setEvery(p.partner.breakEveryVideos);
        setItems(p.partner.breakMaxItems);
        setRows(l.playlists.map((pl) => ({ url: listUrl(pl.playlistId), title: pl.title })));
      })
      .catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  if (!settings) return msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null;
  const needsTerms = enabled && !settings.youtubeTermsAcceptedAt;

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: -1 | 1) => {
    const next = rows.slice();
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setRows(next);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const filled = rows.filter((r) => r.url.trim());
    try {
      await api('/api/partner/youtube-playlists', { method: 'PUT', body: { playlists: filled } });
      const r = await api<{ partner: YoutubeSettings }>('/api/partner/settings', {
        method: 'PATCH',
        body: { youtubeEnabled: enabled, breakEveryVideos: every, breakMaxItems: items, ...(needsTerms && terms ? { youtubeTermsAccepted: true } : {}) },
      });
      setSettings(r.partner);
      setRows(filled);
      setMsg({ kind: 'ok', text: 'Modo YouTube salvo. As TVs aplicam na próxima busca por anúncios.' });
    } catch (err) {
      const index = err instanceof ApiError ? (err.data?.index as number | undefined) : undefined;
      const which = index === undefined ? '' : ` (playlist ${index + 1})`;
      setMsg({ kind: 'error', text: `${errorMessage(err)}${which}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      <Panel
        title="Modo YouTube (teste)"
        description="As TVs tocam as playlists do estabelecimento no player oficial do YouTube e, a cada tantos vídeos, entram os anúncios."
        icon={<IconBrandYoutube size={18} />}
      >
        <div className="settings-stack">
          {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
          <label className="check">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Ligar o modo YouTube nas TVs
          </label>
          {needsTerms && (
            <label className="check">
              <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} required />
              <span>
                A conta do YouTube aberta nas TVs é do estabelecimento, assim como a licença de música ambiente (ECAD).
                O Kraken não bloqueia nem altera os anúncios do YouTube: sem YouTube Premium, eles aparecem normalmente.
              </span>
            </label>
          )}
          <Field label="Intervalo comercial a cada">
            <select value={String(every)} onChange={(e) => setEvery(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n === 1 ? '1 vídeo' : `${n} vídeos`}</option>)}
            </select>
          </Field>
          <Field label="Anúncios por intervalo">
            <select value={String(items)} onChange={(e) => setItems(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n === 1 ? '1 anúncio' : `${n} anúncios`}</option>)}
            </select>
          </Field>
          <p className="field-hint muted">
            Os vídeos nunca são cortados: o intervalo entra quando um termina. Ao fim de uma playlist, a TV passa para a
            próxima e, depois da última, volta à primeira. O som segue o botão de som da TV (começa mudo).
          </p>
          {rows.map((r, i) => (
            <div className="youtube-row" key={i}>
              <Field label={`Playlist ${i + 1} (endereço do YouTube)`}>
                <input value={r.url} onChange={(e) => update(i, { url: e.target.value })} placeholder="https://www.youtube.com/playlist?list=…" />
              </Field>
              <Field label="Nome (opcional)">
                <input value={r.title} maxLength={80} onChange={(e) => update(i, { title: e.target.value })} />
              </Field>
              <div className="youtube-row-actions">
                <IconButton type="button" icon={<IconArrowUp size={16} />} label="Subir" disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton type="button" icon={<IconArrowDown size={16} />} label="Descer" disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
                <IconButton type="button" icon={<IconTrash size={16} />} label="Remover" onClick={() => setRows(rows.filter((_, j) => j !== i))} />
              </div>
            </div>
          ))}
          {enabled && !rows.some((r) => r.url.trim()) && (
            <Notice kind="info">Sem playlists, as TVs continuam só com os anúncios.</Notice>
          )}
          {rows.length < MAX_PLAYLISTS && (
            <div>
              <button type="button" className="btn" onClick={() => setRows([...rows, { url: '', title: '' }])}>
                <IconPlus size={16} aria-hidden="true" /> Adicionar playlist
              </button>
            </div>
          )}
        </div>
      </Panel>
      <div className="save-bar">
        <button className="btn btn-primary" type="submit" disabled={busy}>Salvar modo YouTube</button>
      </div>
    </form>
  );
}
