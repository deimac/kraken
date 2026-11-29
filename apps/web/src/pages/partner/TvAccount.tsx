import { IconAlertTriangle, IconDeviceTv, IconKey, IconPencil, IconPlugConnectedX, IconStethoscope, IconWorldWww } from '@tabler/icons-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../../api';
import { errorMessage } from '../../messages';
import { deviceName, timeAgo } from '../../format';
import { ConfirmDialog, IconButton, Notice, PageHeader, Pager, Panel } from '../../ui';

interface EventMedia {
  name: string | null; type: 'image' | 'video' | 'card'; kind: 'commercial' | 'house' | 'network' | 'institutional';
  campaignId: string | null; campaignName: string | null;
}
interface TvEvent {
  kind: string; detail?: string | null; at: string; userAgent: string | null; tvId: string | null; tvLabel: string | null;
  mediaId?: string | null; media?: EventMedia | null; playerVersion?: string | null;
}

/** Which media a problem was about, as the partner knows it. */
function mediaLabel(e: TvEvent): string | null {
  const m = e.media;
  if (!m) return e.mediaId ? 'Mídia que não existe mais' : null;
  if (m.kind === 'network') return 'Conteúdo da rede Kraken';
  if (m.kind === 'institutional') return 'Conteúdo institucional Kraken';
  const name = m.name ?? (m.type === 'video' ? 'Vídeo' : 'Imagem');
  return m.kind === 'house' ? `${name} · Minhas Mídias` : `${name} · ${m.campaignName ?? 'assinatura'}`;
}

const ISSUE_LABEL: Record<string, string> = {
  load_timeout: 'Vídeo não carregou a tempo',
  load_error: 'Erro ao carregar o vídeo',
  image_error: 'Imagem não carregou',
  play_rejected: 'A TV recusou reproduzir o vídeo',
  stalled: 'Vídeo travou durante a exibição',
  video_error: 'Erro durante o vídeo',
  mse_error: 'Vídeo não pôde entrar na sequência (a TV carregou de outro jeito)',
  player_reload: 'O player se recarregou sozinho por estar parado',
  youtube_error: 'Vídeo do YouTube não pode tocar fora do YouTube (pulado)',
  youtube_stalled: 'YouTube não começou a tocar (pulado)',
  youtube_api: 'Não foi possível carregar o YouTube',
};

/** One TV browser signed in to the player (a TV session on the server). */
interface Tv { id: string; label: string | null; youtube: boolean; userAgent: string | null; connectedAt: string; lastSeenAt: string | null; online: boolean }

const tvName = (tv: { label: string | null; userAgent: string | null }) => tv.label || deviceName(tv.userAgent);

const EVENTS_PAGE = 10;

/** Recent problems reported by the partner's TVs, each with the TV that reported it. */
function TvDiagnostics({ tvs }: { tvs: Tv[] }) {
  const [events, setEvents] = useState<TvEvent[] | null>(null);
  // The version now deployed: a problem sent by a player of another version came before the TV updated itself.
  const [version, setVersion] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const load = useCallback(() => {
    api<{ events: TvEvent[]; version?: string | null }>('/api/partner/tv-events')
      .then((r) => {
        setEvents(r.events);
        setVersion(r.version ?? null);
      })
      .catch(() => setEvents([]));
    setPage(1);
  }, []);
  useEffect(load, [load]);
  const byId = new Map(tvs.map((tv) => [tv.id, tv]));
  const pages = Math.max(1, Math.ceil((events?.length ?? 0) / EVENTS_PAGE));
  // A single bad file shows up as the same media again and again.
  const repeated = [...(events ?? []).reduce((acc, e) => {
    const label = e.mediaId ? mediaLabel(e) : null;
    if (label) acc.set(e.mediaId!, { id: e.mediaId!, label, link: e.media?.kind === 'commercial' ? e.media.campaignId : null, count: (acc.get(e.mediaId!)?.count ?? 0) + 1 });
    return acc;
  }, new Map<string, { id: string; label: string; link: string | null; count: number }>()).values()]
    .filter((r) => r.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
  const shownPage = Math.min(page, pages);
  return (
    <Panel
      title="Diagnóstico das TVs"
      description="Problemas que as TVs relataram ao exibir os anúncios, os mais recentes primeiro."
      icon={<IconStethoscope size={18} />}
      action={<button className="btn" type="button" onClick={load}>Atualizar</button>}
    >
      {events === null ? (
        <p className="muted" style={{ margin: 0 }}>Carregando…</p>
      ) : events.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>Nenhum problema relatado pelas TVs.</p>
      ) : (
        <>
        {repeated.length > 0 && (
          <div className="tv-issue-summary">
            <strong>Mídias com mais problemas:</strong>
            <ul>
              {repeated.map((r) => (
                <li key={r.id}>
                  {r.link ? <Link to={`/parceiro/assinaturas/${r.link}`}>{r.label}</Link> : r.label} — {r.count} registros
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="list">
          {events.slice((shownPage - 1) * EVENTS_PAGE, shownPage * EVENTS_PAGE).map((e, i) => {
            const tv = e.tvId ? byId.get(e.tvId) : undefined;
            const name = tv ? tvName(tv) : e.tvLabel || deviceName(e.userAgent);
            return (
              <div className="row" key={i}>
                <div className="row-icon tv-issue-icon" aria-hidden="true"><IconAlertTriangle size={18} /></div>
                <div className="row-main">
                  <div>{ISSUE_LABEL[e.kind] ?? e.kind}</div>
                  {mediaLabel(e) && (
                    <div className="row-sub">
                      {e.media?.kind === 'commercial' && e.media.campaignId
                        ? <Link to={`/parceiro/assinaturas/${e.media.campaignId}`}>{mediaLabel(e)}</Link>
                        : mediaLabel(e)}
                    </div>
                  )}
                  <div className="row-sub">
                    {name}{!e.tvId && ' (desconectada)'} · {new Date(e.at).toLocaleString('pt-BR')}
                    {e.playerVersion && version ? (e.playerVersion === version ? ' · player atual' : ' · player anterior') : ''}
                    {e.detail ? ` · ${e.detail}` : ''}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <Pager page={shownPage} pages={pages} onPage={setPage} label="Páginas do diagnóstico" />
        </>
      )}
    </Panel>
  );
}

function TvRow({ tv, busy, onRename, onYoutube, onDisconnect }: {
  tv: Tv; busy: boolean; onRename: (label: string) => Promise<void>; onYoutube: (on: boolean) => void; onDisconnect: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(tv.label ?? '');
  const name = tvName(tv);
  async function save(e: FormEvent) {
    e.preventDefault();
    await onRename(label.trim());
    setEditing(false);
  }
  return (
    <div className="row tv-row">
      <div className={`row-icon tv-icon ${tv.online ? 'is-online' : ''}`} aria-hidden="true"><IconDeviceTv size={18} /></div>
      <div className="row-main">
        {editing ? (
          <form className="tv-rename" onSubmit={save}>
            <input aria-label="Nome da TV" value={label} maxLength={40} placeholder={deviceName(tv.userAgent)} onChange={(e) => setLabel(e.target.value)} autoFocus />
            <button className="btn btn-primary" type="submit" disabled={busy}>Salvar</button>
            <button className="btn" type="button" onClick={() => { setEditing(false); setLabel(tv.label ?? ''); }}>Cancelar</button>
          </form>
        ) : (
          <div>
            {name}
            {tv.label && <span className="muted"> · {deviceName(tv.userAgent)}</span>}
          </div>
        )}
        <div className="row-sub">
          <span className={`tv-state ${tv.online ? 'is-online' : ''}`}>{tv.online ? 'Online' : 'Offline'}</span>
          {tv.lastSeenAt ? ` · vista ${timeAgo(tv.lastSeenAt)}` : ' · ainda não buscou anúncios'}
          {` · conectada em ${new Date(tv.connectedAt).toLocaleDateString('pt-BR')}`}
        </div>
        <label className="check tv-youtube">
          <input type="checkbox" checked={tv.youtube} disabled={busy} onChange={(e) => onYoutube(e.target.checked)} />
          Modo YouTube: playlists com intervalos de anúncios
        </label>
      </div>
      {!editing && (
        <div className="actions">
          <IconButton icon={<IconPencil size={16} />} label="Renomear" aria-label={`Renomear ${name}`} disabled={busy} onClick={() => setEditing(true)} />
          <IconButton icon={<IconPlugConnectedX size={16} />} label="Desconectar" aria-label={`Desconectar ${name}`} className="btn btn-danger" disabled={busy} onClick={onDisconnect} />
        </div>
      )}
    </div>
  );
}

interface PartnerTv {
  slug: string;
  tvCodeSet?: boolean;
  playerOpen?: boolean;
}

export function TvAccount() {
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [codeSet, setCodeSet] = useState(false);
  const [slug, setSlug] = useState('');
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<{ code: string; link: string; expiresAt: string } | null>(null);
  const [revoking, setRevoking] = useState(false);
  const closeRevoke = useCallback(() => setRevoking(false), []);
  const [tvs, setTvs] = useState<Tv[] | null>(null);
  // Address the TVs open (PLAYER_HOST, e.g. play.krakenads.com.br); until the API says, the panel's own.
  const [tvOrigin, setTvOrigin] = useState(window.location.origin);
  const [disconnecting, setDisconnecting] = useState<Tv | null>(null);
  const closeDisconnect = useCallback(() => setDisconnecting(null), []);
  const loadTvs = useCallback(() => {
    api<{ tvs: Tv[] }>('/api/partner/tvs').then((r) => setTvs(r.tvs)).catch(() => setTvs([]));
  }, []);
  useEffect(loadTvs, [loadTvs]);

  useEffect(() => {
    api<{ partner: PartnerTv; playerOrigin?: string | null }>('/api/partner')
      .then((r) => {
        if (r.playerOrigin) setTvOrigin(r.playerOrigin);
        setCodeSet(Boolean(r.partner.tvCodeSet));
        setSlug(r.partner.slug);
        setOpen(Boolean(r.partner.playerOpen));
      })
      .catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  async function toggleOpen(next: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ partner: PartnerTv }>('/api/partner/settings', { method: 'PATCH', body: { playerOpen: next } });
      setOpen(Boolean(r.partner.playerOpen));
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function generateCode() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ code: string; path: string; expiresAt: string }>('/api/partner/player-code', { method: 'POST' });
      setCode({ code: r.code, link: `${tvOrigin}${r.path}`, expiresAt: r.expiresAt });
      setCodeSet(true);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    try {
      await api('/api/partner/player-sessions/revoke', { method: 'POST' });
      setCode(null);
      setCodeSet(false);
      setTvs([]);
      setMsg({ kind: 'ok', text: 'Todas as TVs foram desconectadas. Gere um código novo para conectar de novo.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setRevoking(false);
      setBusy(false);
    }
  }

  async function change(tv: Tv, patch: { label: string } | { youtube: boolean }) {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/partner/tvs/${tv.id}`, { method: 'PATCH', body: patch });
      const applied = 'label' in patch ? { label: patch.label || null } : patch;
      setTvs((l) => l?.map((x) => (x.id === tv.id ? { ...x, ...applied } : x)) ?? l);
      if ('youtube' in patch) {
        setMsg({ kind: 'ok', text: `${tvName(tv)} ${patch.youtube ? 'passa para o modo YouTube' : 'volta a tocar só anúncios'} na próxima busca por anúncios.` });
      }
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(tv: Tv) {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/partner/tvs/${tv.id}`, { method: 'DELETE' });
      setTvs((l) => l?.filter((x) => x.id !== tv.id) ?? l);
      setMsg({ kind: 'ok', text: `${tvName(tv)} foi desconectada. Para voltar, ela precisa de um código novo ou do acesso direto.` });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setDisconnecting(null);
      setBusy(false);
    }
  }

  const online = tvs?.filter((tv) => tv.online).length ?? 0;
  const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => setMsg({ kind: 'ok', text: 'Copiado.' }));

  return (
    <>
      <PageHeader
        title="Conta da TV"
        subtitle={<>Como as TVs do estabelecimento entram no player. Transição, atualização e ordem dos anúncios ficam em <Link to="/parceiro/configuracoes">Configurações</Link>.</>}
      />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <Panel title="Acesso direto" description="A TV entra só abrindo o endereço, sem código." icon={<IconWorldWww size={18} />}>
        <label className="check">
          <input type="checkbox" checked={open} disabled={busy} onChange={(e) => toggleOpen(e.target.checked)} />
          Ligar acesso direto
        </label>
        {open && slug && (
          <div className="tv-code-link" style={{ marginTop: 8 }}>
            <code>{`${tvOrigin}/player/${slug}`}</code>
            <button className="btn" type="button" onClick={() => copy(`${tvOrigin}/player/${slug}`)}>Copiar endereço</button>
          </div>
        )}
        <p className="muted">
          Se este for o único estabelecimento com acesso direto, basta abrir <strong>{tvOrigin}/player</strong>.
          Prático para testes e para digitar com o controle remoto. Enquanto estiver ligado, qualquer pessoa com o endereço pode
          abrir o player deste estabelecimento; desligue quando terminar de configurar as TVs.
        </p>
      </Panel>
      <Panel title="Conectar uma TV com código" description="O jeito seguro de conectar: um código de uso único." icon={<IconKey size={18} />}>
        <p style={{ marginTop: 0 }}>
          Na TV, abra o navegador no link de acesso — ou abra <strong>{tvOrigin}/player</strong> e digite o código.
          Não é preciso usuário nem senha.
        </p>
        {code ? (
          <div className="tv-code">
            <div className="tv-code-value">{code.code}</div>
            <div className="tv-code-link">
              <code>{code.link}</code>
              <button className="btn" type="button" onClick={() => copy(code.link)}>Copiar link</button>
              <button className="btn" type="button" onClick={() => copy(code.code)}>Copiar código</button>
            </div>
            <p className="muted">
              Vale até {new Date(code.expiresAt).toLocaleString('pt-BR')} e não é mostrado de novo. TVs já conectadas continuam funcionando.
            </p>
          </div>
        ) : (
          codeSet && <p className="muted">Há um código de acesso válido. Gere um novo se precisar conectar outra TV e não tiver o código anotado.</p>
        )}
        <button className="btn btn-primary" type="button" disabled={busy} onClick={generateCode}>
          {codeSet ? 'Gerar novo código' : 'Gerar código de acesso'}
        </button>
      </Panel>
      <Panel
        title="TVs conectadas"
        description={
          tvs === null ? 'Carregando…'
            : tvs.length === 0 ? 'Nenhuma TV conectada ainda. Conecte uma com código ou acesso direto.'
              : `${tvs.length} ${tvs.length === 1 ? 'conectada' : 'conectadas'} · ${online} online agora`
        }
        icon={<IconDeviceTv size={18} />}
        action={<button className="btn" type="button" onClick={loadTvs}>Atualizar</button>}
      >
        {tvs && tvs.length > 0 && (
          <div className="list" style={{ marginBottom: 14 }}>
            {tvs.map((tv) => (
              <TvRow
                key={tv.id}
                tv={tv}
                busy={busy}
                onRename={(label) => change(tv, { label })}
                onYoutube={(youtube) => void change(tv, { youtube })}
                onDisconnect={() => setDisconnecting(tv)} />
            ))}
          </div>
        )}
        <p className="muted field-hint" style={{ marginBottom: 10 }}>
          Uma TV conta como online se buscou anúncios nos últimos 15 minutos. Se um código vazou, desconecte todas e conecte de novo com um código novo.
        </p>
        <button className="btn btn-danger" type="button" disabled={busy} onClick={() => setRevoking(true)}>Desconectar todas as TVs</button>
      </Panel>
      <TvDiagnostics tvs={tvs ?? []} />
      <ConfirmDialog
        open={revoking}
        title="Desconectar todas as TVs"
        confirmLabel="Desconectar"
        danger
        busy={busy}
        onCancel={closeRevoke}
        onConfirm={revoke}
      >
        As TVs param de exibir os anúncios até entrarem de novo com um código novo.
      </ConfirmDialog>
      <ConfirmDialog
        open={disconnecting !== null}
        title="Desconectar TV"
        confirmLabel="Desconectar"
        danger
        busy={busy}
        onCancel={closeDisconnect}
        onConfirm={() => disconnecting && disconnect(disconnecting)}
      >
        {disconnecting && `${tvName(disconnecting)} para de exibir os anúncios até entrar de novo com um código novo ou pelo acesso direto.`}
      </ConfirmDialog>
    </>
  );
}
