import {
  IconAlertCircle, IconArrowLeft, IconCalendar, IconCalendarPlus, IconCash, IconChartBar, IconCircleCheckFilled, IconCheck, IconCloudUpload, IconPhoto, IconPlayerPause, IconPlayerPlay,
  IconRosetteDiscountCheck, IconTrash, IconUpload, IconVideo, IconX,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api';
import { FREQUENCY_LABEL, PIECE_STATUS_LABEL, formatDate, formatPlanPrice, initials, isoDay, lastDay, periodEnd, pieceName, toApiRange } from '../../format';
import { errorMessage } from '../../messages';
import type { Campaign, CampaignDetail, Piece, PieceStatus } from '../../types';
import { Badge, ConfirmDialog, Field, IconButton, Notice, Pager } from '../../ui';
import type { Base } from './SubscriptionList';

const EVENT_LABEL: Record<string, string> = {
  created: 'Assinatura criada',
  paused: 'Pausada',
  resumed: 'Colocada no ar',
  cancelled: 'Cancelada',
  payment: 'Pagamento atualizado',
  piece_added: 'Mídia publicada',
  piece_submitted: 'Mídia enviada para aprovação',
  piece_approved: 'Mídia aprovada',
  piece_rejected: 'Mídia recusada',
  piece_removed: 'Mídia removida',
  period_changed: 'Período alterado',
  submitted: 'Enviada para aprovação',
  approved: 'Aprovada',
  changes_requested: 'Correção pedida',
};

const HISTORY_PAGE = 10;

const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4';
const DAY_MS = 86_400_000;

type Filter = 'all' | Exclude<PieceStatus, 'removed'>;
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'approved', label: 'No ar' },
  { key: 'pending_review', label: 'Aguardando Aprovação' },
  { key: 'rejected', label: 'Recusadas' },
];

type Dialog = { kind: 'reject' | 'remove'; piece: Piece } | { kind: 'cancel' } | { kind: 'period' } | null;

/** A day as YYYY-MM-DD → the next one. */
function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return isoDay(d);
}

/** The API stores the period as [first midnight, midnight after the last day): back to inclusive days for the form. */
function periodDays(c: Pick<Campaign, 'startsAt' | 'endsAt'>): { start: string; end: string } {
  const end = new Date(c.endsAt);
  end.setDate(end.getDate() - 1);
  return { start: isoDay(new Date(c.startsAt)), end: isoDay(end) };
}

/** History line for a period change: the reason holds the period it had before, as "startsAt/endsAt". */
function previousPeriod(reason: string | null): string | null {
  const [startsAt, endsAt] = reason?.split('/') ?? [];
  return startsAt && endsAt ? `antes: ${formatDate(startsAt)} a ${lastDay(endsAt)}` : null;
}

/** Where today falls in the subscription period, for the progress bar. */
function periodInfo(c: Campaign): { progress: number; text: string } {
  const start = new Date(c.startsAt).getTime();
  const end = new Date(c.endsAt).getTime();
  const now = Date.now();
  if (c.status === 'cancelled') return { progress: 0, text: 'Assinatura cancelada' };
  if (now < start) {
    const days = Math.ceil((start - now) / DAY_MS);
    return { progress: 0, text: days === 1 ? 'Começa amanhã' : `Começa em ${days} dias` };
  }
  if (now >= end) return { progress: 1, text: `Encerrada em ${lastDay(c.endsAt)}` };
  const days = Math.ceil((end - now) / DAY_MS);
  return { progress: (now - start) / (end - start), text: days === 1 ? 'Último dia' : `Faltam ${days} dias` };
}

function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div className={`meter${ratio >= 1 ? ' meter-full' : ''}`} role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <span style={{ transform: `scaleX(${ratio})` }} />
    </div>
  );
}

export function SubscriptionDetail({ base }: { base: Base }) {
  const { id } = useParams();
  const isPartner = base === '/parceiro';
  const [data, setData] = useState<CampaignDetail | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [uploads, setUploads] = useState<{ name: string; ok: boolean; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [seconds, setSeconds] = useState('10');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState('');
  const [days, setDays] = useState({ start: '', end: '' });
  const [historyPage, setHistoryPage] = useState(1);
  const [filter, setFilter] = useState<Filter>('all');
  const [dragging, setDragging] = useState(false);

  const load = useCallback(
    () => api<CampaignDetail>(`/api/campaigns/${id}`).then(setData).catch((e) => setMsg({ kind: 'error', text: errorMessage(e) })),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  // One request at a time, even on double clicks.
  async function run(fn: () => Promise<unknown>, ok?: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await load();
      if (ok) setMsg({ kind: 'ok', text: ok });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const closeDialog = useCallback(() => {
    setDialog(null);
    setReason('');
  }, []);

  async function upload(files: File[]) {
    if (!files.length || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setUploads([]);
    const results: { name: string; ok: boolean; text: string }[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      const query = isPartner && file.type.startsWith('image/') && seconds.trim() ? `?displaySeconds=${encodeURIComponent(seconds.trim())}` : '';
      try {
        await api(`/api/campaigns/${id}/pieces${query}`, { method: 'POST', form });
        results.push({ name: file.name, ok: true, text: 'enviada' });
      } catch (err) {
        results.push({ name: file.name, ok: false, text: errorMessage(err) });
      }
      setUploads([...results]);
    }
    await load();
    busyRef.current = false;
    setBusy(false);
  }

  function pickFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    void upload(files);
  }

  if (!data) return msg ? <Notice kind="error">{msg.text}</Notice> : <div className="muted">Carregando…</div>;
  const { campaign: c, plan, pieces, usage, reviews, totalPlays } = data;
  const open = c.status !== 'cancelled';
  const pieceById = new Map(pieces.map((p) => [p.id, p]));
  const period = periodInfo(c);
  // Newest first; the API sends the history oldest first.
  const history = [...reviews].reverse();
  const historyPages = Math.max(1, Math.ceil(history.length / HISTORY_PAGE));
  const shownPage = Math.min(historyPage, historyPages);
  const historyShown = history.slice((shownPage - 1) * HISTORY_PAGE, shownPage * HISTORY_PAGE);

  const canRemove = (p: Piece) => (isPartner ? true : p.status === 'pending_review' || p.status === 'rejected');
  const count = (f: Filter) => (f === 'all' ? pieces.length : pieces.filter((p) => p.status === f).length);
  const tabs = FILTERS.filter((f) => f.key === 'all' || count(f.key) > 0);
  const active: Filter = count(filter) > 0 ? filter : 'all';
  const shown = active === 'all' ? pieces : pieces.filter((p) => p.status === active);

  const drop = open
    ? {
        onDragOver: (e: DragEvent) => {
          if (![...e.dataTransfer.types].includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          setDragging(false);
          void upload([...e.dataTransfer.files]);
        },
      }
    : {};

  return (
    <>
      <section className="sub-hero" aria-labelledby="sub-title">
        <div className="sub-hero-top">
          <Link className="back-link" to={`${base}/assinaturas`}>
            <IconArrowLeft size={16} />
            {isPartner ? 'Assinaturas' : 'Minhas Assinaturas'}
          </Link>
          {isPartner && open && (
            <div className="actions">
              {c.status === 'active' ? (
                <IconButton icon={<IconPlayerPause size={16} />} label="Pausar" disabled={busy} onClick={() => run(() => api(`/api/campaigns/${c.id}/pause`, { method: 'POST' }))} />
              ) : (
                <IconButton icon={<IconPlayerPlay size={16} />} label="Colocar no ar" className="btn btn-primary" disabled={busy} onClick={() => run(() => api(`/api/campaigns/${c.id}/resume`, { method: 'POST' }))} />
              )}
              <IconButton
                icon={<IconCash size={16} />}
                label={c.paymentStatus === 'paid' ? 'Marcar como pendente' : 'Marcar como pago'}
                disabled={busy}
                onClick={() =>
                  run(() => api(`/api/campaigns/${c.id}/payment`, { method: 'PATCH', body: { paymentStatus: c.paymentStatus === 'paid' ? 'pending' : 'paid' } }))
                }
              />
              <IconButton
                icon={<IconCalendarPlus size={16} />}
                label="Alterar período"
                disabled={busy}
                onClick={() => {
                  setDays(periodDays(c));
                  setDialog({ kind: 'period' });
                }}
              />
              <IconButton icon={<IconX size={16} />} label="Cancelar assinatura" className="btn btn-danger" disabled={busy} onClick={() => setDialog({ kind: 'cancel' })} />
            </div>
          )}
        </div>

        <div className="sub-hero-main">
          <div className="sub-identity">
            <div className="sub-title-row">
              <h1 id="sub-title">{c.name}</h1>
              <Badge status={c.effectiveStatus} />
            </div>
            {plan && (
              <div className="sub-plan">
                <div className="sub-who">
                  {c.advertiserName && (() => {
                    const who = (
                      <>
                        <span className="avatar avatar-sm" aria-hidden="true">{initials(c.advertiserName)}</span>
                        <span><span className="sub-who-label">Assinante</span><strong>{c.advertiserName}</strong></span>
                      </>
                    );
                    return isPartner && c.advertiserId
                      ? <Link className="sub-who-item" to={`/parceiro/anunciantes/${c.advertiserId}`}>{who}</Link>
                      : <div className="sub-who-item">{who}</div>;
                  })()}
                  <div className="sub-who-item">
                    <span className="sub-plan-icon" aria-hidden="true"><IconRosetteDiscountCheck size={22} /></span>
                    <span><span className="sub-who-label">Plano</span><strong>{plan.name}</strong></span>
                  </div>
                </div>
                <div>
                  {plan.description && <p className="sub-plan-desc">{plan.description}</p>}
                  {plan.benefits && plan.benefits.length > 0 && (
                    <ul className="sub-benefits">
                      {plan.benefits.map((b, i) => <li key={i}><IconCircleCheckFilled size={14} aria-hidden="true" />{b}</li>)}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
          {plan && (
            <div className="sub-price">
              <strong>{formatPlanPrice(c.priceCents, plan.periodMonths)}</strong>
              {open && (
                <span className={`badge ${c.paymentStatus === 'paid' ? 'badge-active' : 'badge-pending'}`}>
                  {c.paymentStatus === 'paid' ? 'Pago' : 'Pagamento pendente'}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="sub-period">
          <div className="sub-period-head">
            <span><IconCalendar size={16} aria-hidden="true" /> {formatDate(c.startsAt)} a {lastDay(c.endsAt)}</span>
            <strong>{period.text}</strong>
          </div>
          <Meter value={Math.round(period.progress * 100)} max={100} label="Período da assinatura" />
        </div>

        <div className="cover" aria-label="O que o plano cobre">
          {plan && (
            <div className="cover-item">
              <span className="cover-label"><IconVideo size={16} aria-hidden="true" />Vídeos</span>
              <strong className="cover-value">{usage.videos}/{plan.maxVideos}</strong>
              <Meter value={usage.videos} max={plan.maxVideos} label="Vídeos usados" />
              <span className="cover-hint">até {plan.maxVideoSeconds} s cada</span>
            </div>
          )}
          {plan && (
            <div className="cover-item">
              <span className="cover-label"><IconPhoto size={16} aria-hidden="true" />Imagens</span>
              <strong className="cover-value">{usage.images}/{plan.maxImages}</strong>
              <Meter value={usage.images} max={plan.maxImages} label="Imagens usadas" />
              <span className="cover-hint">{isPartner ? 'tempo de tela você escolhe' : 'tempo de tela definido pelo estabelecimento'}</span>
            </div>
          )}
          {plan && (
            <div className="cover-item">
              <span className="cover-label">Frequência</span>
              <strong className="cover-value">{FREQUENCY_LABEL[plan.frequencyLevel]}</strong>
              <span className="cover-hint">quanto aparece na fila da TV</span>
            </div>
          )}
        </div>

        {/* Measured, not promised by the plan: depends on how many TVs the partner has and how long they are on. */}
        <div className="sub-plays">
          <span className="sub-plays-icon" aria-hidden="true"><IconChartBar size={18} /></span>
          <div>
            <strong>{totalPlays.toLocaleString('pt-BR')}</strong> {totalPlays === 1 ? 'exibição até agora' : 'exibições até agora'}
            <span className="muted"> · contadas pelas TVs desde o início da assinatura</span>
          </div>
          <Link to={`${base}/relatorios`}>Ver relatório</Link>
        </div>
      </section>

      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {c.status === 'paused' && (
        <Notice kind="info">
          {isPartner ? 'Pausada: as mídias não aparecem nas TVs até você reativar.' : 'Aguardando o estabelecimento colocar esta assinatura no ar.'}
        </Notice>
      )}

      <section className={`media-panel${dragging ? ' is-dragging' : ''}`} aria-labelledby="media-title" {...drop}>
        <div className="media-head">
          <div>
            <h2 id="media-title">{isPartner ? 'Mídias' : 'Minhas Mídias'}</h2>
            <p className="muted">
              {isPartner ? 'As mídias que você envia entram no ar na hora.' : 'As mídias que você enviar passam pela aprovação do estabelecimento.'}{' '}
              Imagens JPEG, PNG ou WebP; vídeos MP4 (H.264).
            </p>
          </div>
          {open && (
            <div className="media-send">
              {isPartner && (
                <Field label="Segundos por imagem">
                  <input type="number" min={1} max={3600} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
                </Field>
              )}
              <label className={`btn btn-primary${busy ? ' is-busy' : ''}`}>
                <IconUpload size={16} />
                Enviar Mídia
                <input ref={fileRef} className="visually-hidden" type="file" multiple accept={ACCEPT} onChange={pickFiles} disabled={busy} />
              </label>
            </div>
          )}
        </div>

        {pieces.length > 0 && (
          <div className="media-tabs" role="group" aria-label="Filtrar mídias">
            {tabs.map((f) => (
              <button key={f.key} type="button" className="media-tab" aria-pressed={active === f.key} onClick={() => setFilter(f.key)}>
                {f.label}
                <span className="media-tab-count">{count(f.key)}</span>
              </button>
            ))}
          </div>
        )}

        {uploads.length > 0 && (
          <ul className="upload-results">
            {uploads.map((u, i) => (
              <li key={i} className={u.ok ? 'ok' : 'error'}>{u.name}: {u.text}</li>
            ))}
          </ul>
        )}

        {pieces.length === 0 ? (
          open ? (
            <button type="button" className="dropzone" onClick={() => fileRef.current?.click()} disabled={busy}>
              <IconCloudUpload size={36} aria-hidden="true" />
              <strong>Envie seu primeiro vídeo ou imagem</strong>
              <span>Arraste os arquivos para cá ou clique para escolher.</span>
            </button>
          ) : (
            <p className="muted">Nenhuma mídia nesta assinatura.</p>
          )
        ) : (
          <div className="media-grid">
            {shown.map((p) => {
              const label = pieceName(p);
              return (
                <article className={`media-card media-${p.status}`} key={p.id}>
                  <div className="media-thumb">
                    {p.mediaType === 'image' ? (
                      <img src={`/api/media/${p.id}`} alt={label} loading="lazy" />
                    ) : (
                      <video src={`/api/media/${p.id}`} muted controls preload="metadata" />
                    )}
                    <span className="media-kind">
                      {p.mediaType === 'image' ? <IconPhoto size={14} aria-hidden="true" /> : <IconVideo size={14} aria-hidden="true" />}
                      {p.mediaType === 'image' ? `Imagem · ${p.displaySeconds} s` : `Vídeo · ${Math.round((p.durationMs ?? 0) / 1000)} s`}
                    </span>
                  </div>
                  <div className="media-body">
                    <div className="media-name">
                      <strong title={label}>{label}</strong>
                      <span className={`chip chip-${p.status}`}>{PIECE_STATUS_LABEL[p.status]}</span>
                    </div>
                    {p.mediaType === 'video' && (
                      <span className="muted" title={p.tvError ?? undefined}>
                        {p.tvReady ? 'Otimizado para TV' : p.tvError ? 'Otimização para TV falhou (toca o original)' : 'Otimizando para TV…'}
                      </span>
                    )}
                    {p.status === 'rejected' && p.reviewReason && (
                      <p className="media-reason"><IconAlertCircle size={16} aria-hidden="true" />Motivo: {p.reviewReason}</p>
                    )}
                    {((isPartner && p.status === 'pending_review') || (open && canRemove(p))) && (
                      <div className="actions">
                        {isPartner && p.status === 'pending_review' && (
                          <>
                            <IconButton icon={<IconCheck size={16} />} label="Aprovar" aria-label={`Aprovar ${label}`} className="btn btn-primary" disabled={busy}
                              onClick={() => run(() => api(`/api/campaigns/${c.id}/pieces/${p.id}/approve`, { method: 'POST' }), `${label} aprovada.`)} />
                            <IconButton icon={<IconX size={16} />} label="Recusar" aria-label={`Recusar ${label}`} disabled={busy} onClick={() => setDialog({ kind: 'reject', piece: p })} />
                          </>
                        )}
                        {open && canRemove(p) && (
                          <IconButton icon={<IconTrash size={16} />} label="Remover" aria-label={`Remover ${label}`} className="btn btn-danger" disabled={busy}
                            onClick={() => setDialog({ kind: 'remove', piece: p })} />
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {dragging && <div className="drop-hint" aria-hidden="true"><IconCloudUpload size={32} />Solte para enviar</div>}
      </section>

      <h2 style={{ marginTop: 24 }}>Histórico</h2>
      <div className="list">
        {historyShown.map((r, i) => (
          <div className="row" key={i}>
            <div className="row-main">
              <div>
                {r.action === 'payment' ? (r.reason === 'paid' ? 'Pagamento marcado como pago' : 'Pagamento marcado como pendente') : EVENT_LABEL[r.action] ?? r.action}
                {r.mediaId && pieceById.get(r.mediaId) ? ` — ${pieceName(pieceById.get(r.mediaId)!)}` : ''}
              </div>
              <div className="row-sub">
                {new Date(r.createdAt).toLocaleString('pt-BR')}
                {r.action === 'period_changed'
                  ? (previousPeriod(r.reason) ? ` · ${previousPeriod(r.reason)}` : '')
                  : r.reason && r.action !== 'payment' ? ` · ${r.reason}` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>
      <Pager page={shownPage} pages={historyPages} onPage={setHistoryPage} label="Páginas do histórico" />

      <ConfirmDialog
        open={dialog?.kind === 'reject'}
        title="Recusar mídia"
        confirmLabel="Recusar"
        danger
        busy={busy || reason.trim().length < 3}
        onCancel={closeDialog}
        onConfirm={() => {
          if (dialog?.kind !== 'reject') return;
          const p = dialog.piece;
          closeDialog();
          void run(() => api(`/api/campaigns/${c.id}/pieces/${p.id}/reject`, { method: 'POST', body: { reason: reason.trim() } }), `${pieceName(p)} recusada.`);
        }}
      >
        <Field label="Motivo">
          <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="O anunciante verá este motivo." />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog?.kind === 'remove'}
        title="Remover mídia"
        confirmLabel="Remover"
        danger
        busy={busy}
        onCancel={closeDialog}
        onConfirm={() => {
          if (dialog?.kind !== 'remove') return;
          const p = dialog.piece;
          closeDialog();
          void run(() => api(`/api/campaigns/${c.id}/pieces/${p.id}/remove`, { method: 'POST' }), `${pieceName(p)} removida.`);
        }}
      >
        {dialog?.kind === 'remove' && `${pieceName(dialog.piece)} sai das TVs e libera a vaga no plano.`}
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog?.kind === 'period'}
        title="Alterar período"
        confirmLabel="Salvar período"
        busy={busy || !days.start || !days.end || days.end < days.start}
        onCancel={closeDialog}
        onConfirm={() => {
          const range = toApiRange(days.start, days.end);
          closeDialog();
          void run(() => api(`/api/campaigns/${c.id}`, { method: 'PATCH', body: range }), 'Período atualizado.');
        }}
      >
        <div className="form-row">
          <Field label="Primeiro dia">
            <input type="date" value={days.start} onChange={(e) => setDays({ ...days, start: e.target.value })} required />
          </Field>
          <Field label="Último dia">
            <input type="date" value={days.end} min={days.start} onChange={(e) => setDays({ ...days, end: e.target.value })} required />
          </Field>
        </div>
        {plan && days.end && (
          <button type="button" className="btn" style={{ marginTop: 12 }} onClick={() => setDays({ ...days, end: periodEnd(nextDay(days.end), plan.periodMonths) })}>
            <IconCalendarPlus size={16} aria-hidden="true" />
            Somar {plan.periodMonths === 1 ? '1 mês' : `${plan.periodMonths} meses`}
          </button>
        )}
        {days.end && days.end < days.start && <p className="muted">O último dia precisa ser igual ou posterior ao primeiro.</p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog?.kind === 'cancel'}
        title="Cancelar assinatura"
        confirmLabel="Cancelar assinatura"
        danger
        busy={busy}
        onCancel={closeDialog}
        onConfirm={() => {
          closeDialog();
          void run(() => api(`/api/campaigns/${c.id}/cancel`, { method: 'POST' }), 'Assinatura cancelada.');
        }}
      >
        As mídias saem das TVs e a assinatura não pode ser reativada.
      </ConfirmDialog>
    </>
  );
}
