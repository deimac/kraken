import {
  IconAlertTriangle, IconArrowLeft, IconCircleCheck, IconDeviceTv, IconLink, IconPlayerPause, IconPlayerPlay, IconPlugConnected,
  IconPlus, IconRefresh, IconSettings, IconStack2, IconWorld, IconX,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../../api';
import { FREQUENCY_LABEL, formatDate, isoDay, lastDay, timeAgo, toApiRange, PIECE_STATUS_LABEL } from '../../format';
import { errorMessage } from '../../messages';
import type { FrequencyLevel, NetworkCampaign, NetworkPiece, Partner, SyncResult } from '../../types';
import { Badge, ChoiceCards, ConfirmDialog, EmptyState, Field, IconButton, Notice, PageHeader, Panel, SearchInput } from '../../ui';

type Msg = { kind: 'ok' | 'error' | 'info'; text: string } | null;

const BASE = '/admin/rede';
const TYPE_LABEL: Record<NetworkPiece['mediaType'], string> = { card: 'Cartão', image: 'Imagem', video: 'Vídeo' };
const FREQUENCY_OPTIONS: { value: FrequencyLevel; label: string; hint: string }[] = [
  { value: 'low', label: 'Baixa', hint: 'Aparece menos que um assinante' },
  { value: 'medium', label: 'Média', hint: 'Como um assinante' },
  { value: 'high', label: 'Alta', hint: 'Aparece mais que um assinante' },
];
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
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const syncText = (r: SyncResult) =>
  `Sincronizado: ${r.created} criadas, ${r.updated} atualizadas, ${r.removed} removidas, ${r.failed} com falha.`;
const CONTENT_HELP = 'O link vem do sistema do anunciante. Na Xplore: Configurações › Chaves do site › Nova chave do tipo Feed, campo Link para o Kraken.';

/**
 * A connection link is the feed address with the access key after "#" (`…/feed#chave=…`). The part after "#" is
 * never sent when the address is opened; Kraken splits the key out and sends it in the x-feed-key header.
 */
export function parseConnectionLink(text: string): { url: string; key: string | null } | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const hash = new URLSearchParams(u.hash.slice(1));
  const key = hash.get('chave') ?? hash.get('key');
  u.hash = '';
  return { url: u.toString(), key: key?.trim() || null };
}

/** Pieces grouped by block, in the order the API sent them. */
export function groupBlocks(pieces: NetworkPiece[]): NetworkPiece[][] {
  const groups = new Map<string, NetworkPiece[]>();
  for (const p of pieces) {
    const key = p.blockKey ?? `_single:${p.id}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()].map((g) => [...g].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)));
}

/** One line on where the campaign's content stands. */
function contentStatus(c: NetworkCampaign): { tone: 'ok' | 'warn' | 'error'; text: string } {
  const f = c.feed;
  if (!f) return { tone: 'warn', text: 'Conteúdo não conectado' };
  if (f.lastStatus === 'error') return { tone: 'error', text: `Erro ao buscar o conteúdo${f.lastError ? `: ${f.lastError}` : ''}` };
  if (!f.lastSyncAt) return { tone: 'warn', text: 'Conteúdo conectado, ainda não sincronizado' };
  return { tone: 'ok', text: `${plural(f.itemsCount, 'peça', 'peças')} · sincronizado ${timeAgo(f.lastSyncAt)}` };
}

function ContentStatus({ campaign }: { campaign: NetworkCampaign }) {
  const s = contentStatus(campaign);
  return (
    <span className={`net-status net-status-${s.tone}`}>
      {s.tone === 'ok' ? <IconCircleCheck size={14} aria-hidden="true" /> : <IconAlertTriangle size={14} aria-hidden="true" />}
      {s.text}
    </span>
  );
}

/** How a network campaign works, in three steps. */
function HowItWorks() {
  return (
    <Panel title="Como funciona" icon={<IconWorld size={20} />}>
      <ol className="net-steps">
        <li>
          <strong>Campanha</strong>
          <span>Período, frequência e os parceiros cujas TVs passam o conteúdo. O parceiro não vê a campanha.</span>
        </li>
        <li>
          <strong>Conteúdo</strong>
          <span>O anunciante monta as peças no sistema dele. O Kraken busca pelo endereço e chave de acesso a cada 10 min.</span>
        </li>
        <li>
          <strong>TV</strong>
          <span>Na vez da campanha, a TV toca um bloco de peças e volta aos anúncios dos assinantes.</span>
        </li>
      </ol>
    </Panel>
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

/** Name, period and frequency: the same fields when creating and editing. */
function CampaignFields(props: {
  name: string; setName: (v: string) => void; frequency: FrequencyLevel; setFrequency: (v: FrequencyLevel) => void;
  start: string; setStart: (v: string) => void; end: string; setEnd: (v: string) => void;
}) {
  return (
    <>
      <Field label="Nome"><input value={props.name} onChange={(e) => props.setName(e.target.value)} required placeholder="Ex.: Xplore Viagens" /></Field>
      <div className="form-row">
        <Field label="Início"><input type="date" value={props.start} onChange={(e) => props.setStart(e.target.value)} required /></Field>
        <Field label="Fim"><input type="date" value={props.end} onChange={(e) => props.setEnd(e.target.value)} required /></Field>
      </div>
      <ChoiceCards legend="Frequência" name="frequency" value={props.frequency} options={FREQUENCY_OPTIONS} onChange={props.setFrequency} />
    </>
  );
}

/** Connection link and auto-approval: the same fields when creating and when connecting later. */
function ContentFields(props: { link: string; setLink: (v: string) => void; auto: boolean; setAuto: (v: boolean) => void; required: boolean }) {
  return (
    <>
      <Field label="Link de conexão">
        <input
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={props.link}
          onChange={(e) => props.setLink(e.target.value)}
          required={props.required}
          placeholder="https://…#chave=…"
        />
      </Field>
      <label className="check">
        <input type="checkbox" checked={props.auto} onChange={(e) => props.setAuto(e.target.checked)} />
        Peças entram nas TVs sem aprovação
      </label>
    </>
  );
}

/** Reads the link for the API; a link without key keeps the saved one, when there is one. */
function readLink(link: string, hasSavedKey: boolean): { url: string; key?: string } | { error: string } {
  const parsed = parseConnectionLink(link);
  if (!parsed) return { error: 'Link de conexão inválido. Cole o link completo, começando com https://.' };
  if (!parsed.key && !hasSavedKey) return { error: 'O link não tem a chave (a parte depois de #chave=). Copie o Link para o Kraken completo.' };
  return parsed.key ? { url: parsed.url, key: parsed.key } : { url: parsed.url };
}

/* ------------------------------------------------------------------ list */

export function NetworkList() {
  const [campaigns, setCampaigns] = useState<NetworkCampaign[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ campaigns: NetworkCampaign[] }>('/api/admin/network')
      .then((r) => setCampaigns(r.campaigns))
      .catch((e) => {
        setCampaigns([]);
        setError(errorMessage(e));
      });
  }, []);

  return (
    <>
      <PageHeader
        title="Rede"
        subtitle="Conteúdo de um anunciante da rede nas TVs dos parceiros escolhidos, entre os anúncios dos assinantes."
        action={<Link className="btn btn-primary" to={`${BASE}/nova`}><IconPlus size={16} />Nova campanha</Link>}
      />
      {error && <Notice kind="error">{error}</Notice>}
      {campaigns !== null && campaigns.length === 0 ? (
        <>
          <Panel title="Campanhas de rede" icon={<IconWorld size={20} />}>
            <EmptyState icon={<IconWorld size={28} />} title="Nenhuma campanha de rede">
              Crie uma campanha para o conteúdo de um anunciante passar nas TVs dos parceiros.
            </EmptyState>
          </Panel>
          <HowItWorks />
        </>
      ) : (
        <div className="list">
          {(campaigns ?? []).map((c) => (
            <Link className="row" key={c.id} to={`${BASE}/${c.id}`}>
              <div className="row-icon" aria-hidden="true"><IconWorld size={18} /></div>
              <div className="row-main">
                <strong>{c.name}</strong>
                <div className="row-sub">
                  {formatDate(c.startsAt)} a {lastDay(c.endsAt)} · frequência {FREQUENCY_LABEL[c.frequencyLevel].toLowerCase()} ·{' '}
                  {plural(c.partnerIds.length, 'parceiro', 'parceiros')}
                </div>
                <div className="row-sub"><ContentStatus campaign={c} /></div>
              </div>
              <Badge status={c.effectiveStatus} />
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ new */

export function NetworkNew() {
  const navigate = useNavigate();
  const [partners, setPartners] = useState<Partner[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<FrequencyLevel>('medium');
  const [start, setStart] = useState(isoDay(new Date()));
  const [end, setEnd] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [link, setLink] = useState('');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ partners: Partner[] }>('/api/admin/partners').then((r) => setPartners(r.partners)).catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (end < start) return setMsg({ kind: 'error', text: 'A data de término precisa ser igual ou posterior à de início.' });
    if (chosen.length === 0) return setMsg({ kind: 'error', text: 'Escolha pelo menos um parceiro.' });
    const content = link.trim() ? readLink(link, false) : null;
    if (content && 'error' in content) return setMsg({ kind: 'error', text: content.error });
    setBusy(true);
    let id: string | null = null;
    try {
      const r = await api<{ campaign: NetworkCampaign }>('/api/admin/network', {
        method: 'POST',
        body: { name, frequencyLevel: frequency, ...toApiRange(start, end), partnerIds: chosen },
      });
      id = r.campaign.id;
      if (content) {
        await api(`/api/admin/network/${id}/feed`, { method: 'PUT', body: { ...content, autoApprove: auto } });
        await api(`/api/admin/network/${id}/feed/sync`, { method: 'POST' });
      }
      navigate(`${BASE}/${id}`);
    } catch (err) {
      // Once the campaign exists, its page shows what is still missing.
      if (id) navigate(`${BASE}/${id}`);
      else setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Link className="back-link" to={BASE}><IconArrowLeft size={16} />Rede</Link>
      <PageHeader title="Nova campanha de rede" />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="form form-wide" onSubmit={create}>
        <Panel title="1. Campanha" icon={<IconSettings size={20} />}>
          <div className="form">
            <CampaignFields {...{ name, setName, frequency, setFrequency, start, setStart, end, setEnd }} />
          </div>
        </Panel>
        <Panel title="2. Onde passa" description="As TVs desses parceiros passam o conteúdo. Eles não veem a campanha." icon={<IconDeviceTv size={20} />}>
          <PartnerPicker partners={partners} value={chosen} onChange={setChosen} />
        </Panel>
        <Panel title="3. Conteúdo" description={`${CONTENT_HELP} Pode conectar depois.`} icon={<IconPlugConnected size={20} />}>
          <div className="form">
            <ContentFields {...{ link, setLink, auto, setAuto }} required={false} />
          </div>
        </Panel>
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>Criar campanha</button>
          <Link className="btn" to={BASE}>Cancelar</Link>
        </div>
      </form>
    </>
  );
}

/* ------------------------------------------------------------------ detail */

type Call = (path: string, method: string, body?: unknown) => Promise<{ campaign: NetworkCampaign; result?: SyncResult } | null>;

export function NetworkDetail() {
  const { id } = useParams();
  const [campaign, setCampaign] = useState<NetworkCampaign | null | undefined>(undefined);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    api<{ campaigns: NetworkCampaign[] }>('/api/admin/network')
      .then((r) => setCampaign(r.campaigns.find((c) => c.id === id) ?? null))
      .catch((e) => {
        setCampaign(null);
        setMsg({ kind: 'error', text: errorMessage(e) });
      });
    api<{ partners: Partner[] }>('/api/admin/partners').then((r) => setPartners(r.partners)).catch((e) => setMsg({ kind: 'error', text: errorMessage(e) }));
  }, [id]);

  const call: Call = async (path, method, body) => {
    setBusy(true);
    try {
      const r = await api<{ campaign: NetworkCampaign; result?: SyncResult }>(`/api/admin/network/${id}${path}`, { method, body });
      setCampaign(r.campaign);
      return r;
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (campaign === undefined) return null;
  if (campaign === null) {
    return (
      <>
        <Link className="back-link" to={BASE}><IconArrowLeft size={16} />Rede</Link>
        {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : <EmptyState title="Campanha não encontrada" />}
      </>
    );
  }

  const c = campaign;
  const closed = c.status === 'cancelled';
  const names = partners.filter((p) => c.partnerIds.includes(p.id)).map((p) => p.name);

  return (
    <>
      <div className="net-top">
        <Link className="back-link" to={BASE}><IconArrowLeft size={16} />Rede</Link>
        {!closed && (
          <div className="actions">
            {c.status === 'active' && <IconButton icon={<IconPlayerPause size={16} />} label="Pausar" disabled={busy} onClick={() => call('/pause', 'POST')} />}
            {c.status === 'paused' && <IconButton icon={<IconPlayerPlay size={16} />} label="Retomar" className="btn btn-primary" disabled={busy} onClick={() => call('/resume', 'POST')} />}
            <IconButton icon={<IconX size={16} />} label="Encerrar" className="btn btn-danger" disabled={busy} onClick={() => setCancelling(true)} />
          </div>
        )}
      </div>
      <PageHeader
        title={c.name}
        subtitle={
          <>
            {formatDate(c.startsAt)} a {lastDay(c.endsAt)} · frequência {FREQUENCY_LABEL[c.frequencyLevel].toLowerCase()} ·{' '}
            {names.length ? names.join(', ') : plural(c.partnerIds.length, 'parceiro', 'parceiros')}
          </>
        }
        action={<Badge status={c.effectiveStatus} />}
      />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {!closed && <ContentPanel campaign={c} call={call} busy={busy} onMsg={setMsg} />}
      <PiecesPanel campaign={c} call={call} />
      {!closed && <SettingsPanel key={c.id} campaign={c} partners={partners} call={call} busy={busy} onMsg={setMsg} />}
      <ConfirmDialog
        open={cancelling}
        title={`Encerrar ${c.name}?`}
        confirmLabel="Encerrar campanha"
        danger
        busy={busy}
        onConfirm={async () => {
          await call('/cancel', 'POST');
          setCancelling(false);
        }}
        onCancel={() => setCancelling(false)}
      >
        A campanha sai da rotação das TVs e não pode ser retomada.
      </ConfirmDialog>
    </>
  );
}

function ContentPanel({ campaign: c, call, busy, onMsg }: { campaign: NetworkCampaign; call: Call; busy: boolean; onMsg: (m: Msg) => void }) {
  const feed = c.feed;
  const [editing, setEditing] = useState(!feed);
  const [link, setLink] = useState('');
  const [auto, setAuto] = useState(feed?.autoApprove ?? true);
  const [removing, setRemoving] = useState(false);

  async function sync() {
    const r = await call('/feed/sync', 'POST');
    if (r?.result) onMsg({ kind: r.result.failed > 0 ? 'info' : 'ok', text: syncText(r.result) });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const content = !link.trim() && feed ? { url: feed.url } : readLink(link, !!feed);
    if ('error' in content) return onMsg({ kind: 'error', text: content.error });
    const r = await call('/feed', 'PUT', { ...content, autoApprove: auto });
    if (!r) return;
    setLink('');
    setEditing(false);
    await sync();
  }

  const showForm = editing || !feed;
  return (
    <Panel
      title="Conteúdo"
      description={showForm ? CONTENT_HELP : 'O Kraken busca o conteúdo a cada 10 min: peças novas e alteradas entram, as que saem somem das TVs.'}
      icon={<IconPlugConnected size={20} />}
      action={
        showForm ? undefined : (
          <div className="actions">
            <IconButton icon={<IconRefresh size={16} />} label="Sincronizar agora" className="btn btn-primary" disabled={busy} onClick={sync} />
            <IconButton icon={<IconLink size={16} />} label="Alterar conexão" disabled={busy} onClick={() => setEditing(true)} />
          </div>
        )
      }
    >
      {showForm ? (
        <form className="form" onSubmit={save}>
          {!feed && <Notice kind="info">Sem conteúdo conectado, a campanha não tem o que passar nas TVs.</Notice>}
          {feed && <div className="row-sub">Conectado a {feed.url} · chave {feed.keyHint}. Para trocar, cole um link novo.</div>}
          <ContentFields {...{ link, setLink, auto, setAuto }} required={!feed} />
          <div className="actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>{feed ? 'Salvar e sincronizar' : 'Conectar e sincronizar'}</button>
            {feed && <button type="button" className="btn" disabled={busy} onClick={() => setEditing(false)}>Cancelar</button>}
            {feed && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRemoving(true)}>Desconectar</button>}
          </div>
        </form>
      ) : (
        <div className="net-feed">
          <ContentStatus campaign={c} />
          <div className="row-sub">
            {feed.url} · chave {feed.keyHint} · {feed.autoApprove ? 'peças entram sem aprovação' : 'peças aguardam aprovação'}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={removing}
        title="Desconectar o conteúdo?"
        confirmLabel="Desconectar"
        danger
        busy={busy}
        onConfirm={async () => {
          const r = await call('/feed', 'DELETE');
          setRemoving(false);
          if (r) {
            setLink('');
            setAuto(true);
            setEditing(true);
          }
        }}
        onCancel={() => setRemoving(false)}
      >
        As peças vindas desse conteúdo saem das TVs.
      </ConfirmDialog>
    </Panel>
  );
}

function PiecesPanel({ campaign: c, call }: { campaign: NetworkCampaign; call: Call }) {
  const blocks = useMemo(() => groupBlocks(c.pieces), [c.pieces]);
  return (
    <Panel
      title="Peças nas TVs"
      description="Na vez da campanha, a TV toca um bloco inteiro; na vez seguinte, o próximo. As peças são editadas no sistema do anunciante."
      icon={<IconStack2 size={20} />}
    >
      {blocks.length === 0 ? (
        <EmptyState icon={<IconStack2 size={28} />} title="Nenhuma peça">
          {c.feed ? 'Monte um bloco no sistema do anunciante e sincronize.' : 'Conecte o conteúdo para trazer as peças.'}
        </EmptyState>
      ) : (
        blocks.map((block, i) => (
          <BlockGroup key={block[0]!.blockKey ?? block[0]!.id} label={`Bloco ${i + 1}`}>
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
          </BlockGroup>
        ))
      )}
    </Panel>
  );
}

function BlockGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="net-block">
      <div className="net-block-title">{label}</div>
      <div className="list">{children}</div>
    </div>
  );
}

function SettingsPanel({ campaign: c, partners, call, busy, onMsg }: {
  campaign: NetworkCampaign; partners: Partner[]; call: Call; busy: boolean; onMsg: (m: Msg) => void;
}) {
  const [name, setName] = useState(c.name);
  const [frequency, setFrequency] = useState(c.frequencyLevel);
  const [start, setStart] = useState(isoDay(new Date(c.startsAt)));
  const [end, setEnd] = useState(endDay(c.endsAt));
  const [ids, setIds] = useState(c.partnerIds);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (end < start) return onMsg({ kind: 'error', text: 'A data de término precisa ser igual ou posterior à de início.' });
    if (ids.length === 0) return onMsg({ kind: 'error', text: 'Escolha pelo menos um parceiro.' });
    const r = await call('', 'PATCH', { name, frequencyLevel: frequency, ...toApiRange(start, end), partnerIds: ids });
    if (r) onMsg({ kind: 'ok', text: 'Alterações salvas.' });
  }

  return (
    <Panel title="Campanha e parceiros" icon={<IconSettings size={20} />}>
      <form className="form form-wide" onSubmit={save}>
        <CampaignFields {...{ name, setName, frequency, setFrequency, start, setStart, end, setEnd }} />
        <PartnerPicker partners={partners} value={ids} onChange={setIds} />
        <div><button className="btn btn-primary" type="submit" disabled={busy}>Salvar alterações</button></div>
      </form>
    </Panel>
  );
}
