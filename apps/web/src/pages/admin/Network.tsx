import { IconPlayerPause, IconPlayerPlay, IconRefresh, IconWorld } from '@tabler/icons-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { FREQUENCY_LABEL, formatDate, isoDay, lastDay, timeAgo, toApiRange, PIECE_STATUS_LABEL } from '../../format';
import { errorMessage } from '../../messages';
import type { FrequencyLevel, NetworkCampaign, NetworkPiece, Partner, SyncResult } from '../../types';
import { Badge, ConfirmDialog, EmptyState, Field, IconButton, Notice, PageHeader, Panel, SearchInput } from '../../ui';

type Msg = { kind: 'ok' | 'error'; text: string } | null;

const TYPE_LABEL: Record<NetworkPiece['mediaType'], string> = { card: 'Cartão', image: 'Imagem', video: 'Vídeo' };
const pieceTitle = (p: NetworkPiece) => p.originalName ?? p.card?.title ?? TYPE_LABEL[p.mediaType];
const pieceTime = (p: NetworkPiece) => {
  const s = p.displaySeconds ?? (p.durationMs !== null ? Math.round(p.durationMs / 1000) : null);
  return s === null ? '' : `${s} s`;
};
const endDay = (endsAt: string) => {
  const d = new Date(endsAt);
  d.setDate(d.getDate() - 1);
  return isoDay(d);
};

/** Pieces grouped by block, in the order the API sent them. */
export function groupBlocks(pieces: NetworkPiece[]): NetworkPiece[][] {
  const groups = new Map<string, NetworkPiece[]>();
  for (const p of pieces) {
    const key = p.blockKey ?? `_single:${p.id}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()].map((g) => [...g].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)));
}

function FrequencySelect({ value, onChange }: { value: FrequencyLevel; onChange: (v: FrequencyLevel) => void }) {
  return (
    <Field label="Frequência">
      <select value={value} onChange={(e) => onChange(e.target.value as FrequencyLevel)}>
        <option value="low">Baixa</option>
        <option value="medium">Média</option>
        <option value="high">Alta</option>
      </select>
    </Field>
  );
}

function PartnerPicker({ partners, value, onChange }: { partners: Partner[]; value: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState('');
  const shown = partners.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const activeIds = partners.filter((p) => p.status === 'active').map((p) => p.id);
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <fieldset className="choices">
      <legend>Parceiros ({value.length} de {activeIds.length})</legend>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <SearchInput value={q} onChange={setQ} placeholder="Nome do parceiro" />
        <button type="button" className="btn" onClick={() => onChange(activeIds)}>Todos</button>
        <button type="button" className="btn" onClick={() => onChange([])}>Nenhum</button>
      </div>
      <div className="list">
        {shown.map((p) => (
          <label className="row check" key={p.id}>
            <input type="checkbox" checked={value.includes(p.id)} disabled={p.status !== 'active'} onChange={() => toggle(p.id)} />
            <span className="row-main">{p.name}</span>
            {p.status !== 'active' && <span className="badge badge-off">Inativo</span>}
          </label>
        ))}
        {shown.length === 0 && <div className="row muted">Nenhum parceiro encontrado.</div>}
      </div>
    </fieldset>
  );
}

export function Network() {
  const [campaigns, setCampaigns] = useState<NetworkCampaign[] | null>(null);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<FrequencyLevel>('medium');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ campaigns: NetworkCampaign[] }>('/api/admin/network')
      .then((r) => setCampaigns(r.campaigns))
      .catch((e) => {
        setCampaigns([]);
        setMsg({ kind: 'error', text: errorMessage(e) });
      });
    api<{ partners: Partner[] }>('/api/admin/partners').then((r) => setPartners(r.partners)).catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  const replace = (c: NetworkCampaign) => setCampaigns((list) => (list ?? []).map((x) => (x.id === c.id ? c : x)));

  async function create(e: FormEvent) {
    e.preventDefault();
    if (end < start) return setMsg({ kind: 'error', text: 'A data de término precisa ser igual ou posterior à de início.' });
    setBusy(true);
    try {
      const r = await api<{ campaign: NetworkCampaign }>('/api/admin/network', {
        method: 'POST',
        body: { name, frequencyLevel: frequency, ...toApiRange(start, end), partnerIds: chosen },
      });
      setCampaigns((list) => [r.campaign, ...(list ?? [])]);
      setOpen(r.campaign.id);
      setName('');
      setStart('');
      setEnd('');
      setChosen([]);
      setMsg({ kind: 'ok', text: 'Campanha criada. Configure o feed para trazer as peças.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Rede" subtitle="Conteúdo da rede que passa nas TVs dos parceiros escolhidos, sem aparecer para eles." />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <Panel title="Campanhas de rede" icon={<IconWorld size={20} />}>
        {campaigns !== null && campaigns.length === 0 ? (
          <EmptyState icon={<IconWorld size={28} />} title="Nenhuma campanha de rede">
            Conteúdo da rede que passa nas TVs dos parceiros escolhidos, sem aparecer para eles.
          </EmptyState>
        ) : (
          <div className="list">
            {(campaigns ?? []).map((c) => (
              <div key={c.id}>
                <div
                  className="row"
                  role="button"
                  tabIndex={0}
                  aria-expanded={open === c.id}
                  aria-label={`Abrir ${c.name}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setOpen(open === c.id ? null : c.id)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(open === c.id ? null : c.id))}
                >
                  <div className="row-main">
                    <div>{c.name}</div>
                    <div className="row-sub">
                      {formatDate(c.startsAt)} a {lastDay(c.endsAt)} · frequência {FREQUENCY_LABEL[c.frequencyLevel].toLowerCase()} ·{' '}
                      {c.partnerIds.length} {c.partnerIds.length === 1 ? 'parceiro' : 'parceiros'}
                    </div>
                    <div className="row-sub">
                      {c.feed === null
                        ? 'Sem feed'
                        : c.feed.lastStatus === 'error'
                          ? `Feed com erro${c.feed.lastSyncAt ? ` · ${timeAgo(c.feed.lastSyncAt)}` : ''}${c.feed.lastError ? `: ${c.feed.lastError}` : ''}`
                          : c.feed.lastSyncAt
                            ? `Feed sincronizado ${timeAgo(c.feed.lastSyncAt)} · ${c.feed.itemsCount} ${c.feed.itemsCount === 1 ? 'peça' : 'peças'}`
                            : 'Feed ainda não sincronizado'}
                    </div>
                  </div>
                  <Badge status={c.effectiveStatus} />
                </div>
                {open === c.id && (
                  <NetworkEditor
                    campaign={c}
                    partners={partners}
                    onChange={replace}
                    onMsg={setMsg}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Nova campanha de rede">
        <form className="form" onSubmit={create}>
          <Field label="Nome"><input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <FrequencySelect value={frequency} onChange={setFrequency} />
          <div className="form-row">
            <Field label="Início"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></Field>
            <Field label="Fim"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} required /></Field>
          </div>
          <PartnerPicker partners={partners} value={chosen} onChange={setChosen} />
          <div><button className="btn btn-primary" type="submit" disabled={busy}>Criar campanha</button></div>
        </form>
      </Panel>
    </>
  );
}

function NetworkEditor({ campaign, partners, onChange, onMsg }: {
  campaign: NetworkCampaign; partners: Partner[]; onChange: (c: NetworkCampaign) => void; onMsg: (m: Msg) => void;
}) {
  const c = campaign;
  const [name, setName] = useState(c.name);
  const [frequency, setFrequency] = useState(c.frequencyLevel);
  const [start, setStart] = useState(isoDay(new Date(c.startsAt)));
  const [end, setEnd] = useState(endDay(c.endsAt));
  const [ids, setIds] = useState(c.partnerIds);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const closed = c.status === 'cancelled';

  async function call(path: string, method: string, body?: unknown) {
    setBusy(true);
    try {
      const r = await api<{ campaign: NetworkCampaign; result?: SyncResult }>(`/api/admin/network/${c.id}${path}`, { method, body });
      onChange(r.campaign);
      return r;
    } catch (err) {
      onMsg({ kind: 'error', text: errorMessage(err) });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (end < start) return onMsg({ kind: 'error', text: 'A data de término precisa ser igual ou posterior à de início.' });
    const r = await call('', 'PATCH', { name, frequencyLevel: frequency, ...toApiRange(start, end), partnerIds: ids });
    if (r) onMsg({ kind: 'ok', text: 'Alterações salvas.' });
  }

  async function cancel() {
    await call('/cancel', 'POST');
    setCancelling(false);
  }

  return (
    <section className="card" aria-label={`Campanha ${c.name}`} style={{ margin: 12 }}>
      <form className="form" onSubmit={save}>
        <Field label="Nome"><input value={name} onChange={(e) => setName(e.target.value)} required disabled={closed} /></Field>
        <FrequencySelect value={frequency} onChange={setFrequency} />
        <div className="form-row">
          <Field label="Início"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} required disabled={closed} /></Field>
          <Field label="Fim"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} required disabled={closed} /></Field>
        </div>
        <PartnerPicker partners={partners} value={ids} onChange={setIds} />
        {!closed && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" type="submit" disabled={busy}>Salvar</button>
            {c.status === 'active' && <IconButton icon={<IconPlayerPause size={16} />} label="Pausar" disabled={busy} onClick={() => call('/pause', 'POST')} />}
            {c.status === 'paused' && <IconButton icon={<IconPlayerPlay size={16} />} label="Retomar" disabled={busy} onClick={() => call('/resume', 'POST')} />}
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setCancelling(true)}>Encerrar</button>
          </div>
        )}
      </form>
      {!closed && <FeedSection campaign={c} call={call} onMsg={onMsg} />}
      <PiecesSection campaign={c} call={call} />
      <ConfirmDialog
        open={cancelling}
        title={`Encerrar ${c.name}?`}
        confirmLabel="Encerrar campanha"
        danger
        busy={busy}
        onConfirm={cancel}
        onCancel={() => setCancelling(false)}
      >
        A campanha sai da rotação das TVs e não pode ser retomada.
      </ConfirmDialog>
    </section>
  );
}

type Call = (path: string, method: string, body?: unknown) => Promise<{ campaign: NetworkCampaign; result?: SyncResult } | null>;

function FeedSection({ campaign: c, call, onMsg }: { campaign: NetworkCampaign; call: Call; onMsg: (m: Msg) => void }) {
  const feed = c.feed;
  const [url, setUrl] = useState(feed?.url ?? '');
  const [key, setKey] = useState('');
  const [auto, setAuto] = useState(feed?.autoApprove ?? true);
  const [result, setResult] = useState<SyncResult | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const r = await call('/feed', 'PUT', { url, ...(key ? { key } : {}), autoApprove: auto });
      if (r) {
        setKey('');
        onMsg({ kind: 'ok', text: 'Feed salvo.' });
      }
    });
  };
  const sync = () =>
    run(async () => {
      const r = await call('/feed/sync', 'POST');
      if (r?.result) setResult(r.result);
    });
  const remove = () =>
    run(async () => {
      const r = await call('/feed', 'DELETE');
      setRemoving(false);
      if (r) {
        setUrl('');
        setKey('');
        setAuto(true);
        setResult(null);
      }
    });

  return (
    <div style={{ marginTop: 20 }}>
      <h2>Feed</h2>
      <form className="form" onSubmit={save}>
        <Field label="Endereço do feed"><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required /></Field>
        <Field label={feed ? 'Nova chave (opcional)' : 'Chave'}>
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required={!feed} />
        </Field>
        {feed && <div className="row-sub">Chave salva {feed.keyHint}</div>}
        <label className="check">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          Aprovar peças automaticamente
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" type="submit" disabled={busy}>Salvar feed</button>
          {feed && <IconButton icon={<IconRefresh size={16} />} label="Sincronizar agora" disabled={busy} onClick={sync} />}
          {feed && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRemoving(true)}>Remover feed</button>}
        </div>
      </form>
      {feed && (
        <div style={{ marginTop: 12 }}>
          <div className="row-sub">
            {feed.lastSyncAt ? `Último sync ${timeAgo(feed.lastSyncAt)}` : 'Ainda não sincronizado'}
            {feed.lastStatus === 'ok' && ' · ok'}
          </div>
          {feed.lastStatus === 'error' && <Notice kind="error">{feed.lastError ?? 'Falha ao sincronizar o feed.'}</Notice>}
          {result && (
            <Notice kind={result.failed > 0 ? 'info' : 'ok'}>
              Sincronizado: {result.created} criadas, {result.updated} atualizadas, {result.removed} removidas, {result.failed} com falha.
            </Notice>
          )}
        </div>
      )}
      <ConfirmDialog
        open={removing}
        title="Remover o feed?"
        confirmLabel="Remover feed"
        danger
        busy={busy}
        onConfirm={remove}
        onCancel={() => setRemoving(false)}
      >
        As peças vindas do feed saem da rotação das TVs.
      </ConfirmDialog>
    </div>
  );
}

function PiecesSection({ campaign: c, call }: { campaign: NetworkCampaign; call: Call }) {
  const blocks = useMemo(() => groupBlocks(c.pieces), [c.pieces]);
  if (blocks.length === 0) return null;
  return (
    <div style={{ marginTop: 20 }}>
      <h2>Peças do feed</h2>
      <p className="row-sub">Editadas na origem do feed.</p>
      {blocks.map((block, i) => (
        <div key={block[0]!.blockKey ?? block[0]!.id} role="group" aria-label={`Bloco ${i + 1}`} style={{ marginTop: 12 }}>
          <strong>Bloco {i + 1}</strong>
          <div className="list">
            {block.map((p) => (
              <div className="row" key={p.id}>
                <div className="row-main">
                  <div>{pieceTitle(p)}</div>
                  <div className="row-sub">{[TYPE_LABEL[p.mediaType], pieceTime(p)].filter(Boolean).join(' · ')}</div>
                </div>
                <span className={`chip chip-${p.status}`}>{PIECE_STATUS_LABEL[p.status]}</span>
                {p.status === 'pending_review' && (
                  <>
                    <button type="button" className="btn btn-primary" aria-label={`Aprovar ${pieceTitle(p)}`} onClick={() => call(`/pieces/${p.id}/approve`, 'POST')}>Aprovar</button>
                    <button type="button" className="btn btn-danger" aria-label={`Recusar ${pieceTitle(p)}`} onClick={() => call(`/pieces/${p.id}/reject`, 'POST')}>Recusar</button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
