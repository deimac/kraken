import { IconCash, IconClockPause, IconHourglass, IconPlayerPlay, IconPlus, IconReceipt } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api';
import { formatDate, initials, lastDay } from '../../format';
import { errorMessage } from '../../messages';
import type { Campaign } from '../../types';
import { Badge, EmptyState, Notice, PageHeader, SearchInput, StatCard } from '../../ui';

export type Base = '/parceiro' | '/anunciante';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const DAY_MS = 86_400_000;
function periodProgress(c: Campaign): number {
  const start = new Date(c.startsAt).getTime();
  const end = new Date(c.endsAt).getTime();
  return Math.min(1, Math.max(0, (Date.now() - start) / (end - start)));
}
function periodText(c: Campaign): string {
  if (c.status === 'cancelled') return 'Cancelada';
  const now = Date.now();
  const start = new Date(c.startsAt).getTime();
  const end = new Date(c.endsAt).getTime();
  if (now < start) return `Começa em ${Math.ceil((start - now) / DAY_MS)} d`;
  if (now >= end) return 'Encerrada';
  return `Faltam ${Math.ceil((end - now) / DAY_MS)} d`;
}

export function SubscriptionList({ base }: { base: Base }) {
  const [list, setList] = useState<Campaign[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    api<{ campaigns: Campaign[] }>('/api/campaigns').then((r) => setList(r.campaigns)).catch((e) => setError(errorMessage(e)));
  }, []);

  const isPartner = base === '/parceiro';
  const all = list ?? [];
  const live = all.filter((c) => c.status !== 'cancelled');
  const term = q.trim().toLowerCase();
  const shown = term
    ? all.filter((c) => `${c.name} ${c.advertiserName ?? ''} ${c.planName ?? ''}`.toLowerCase().includes(term))
    : all;

  return (
    <>
      <PageHeader
        title={isPartner ? 'Assinaturas' : 'Minhas Assinaturas'}
        subtitle={isPartner ? 'Cada assinatura junta um anunciante, um plano e um período, com as mídias que passam nas TVs.' : 'Seus anúncios nas TVs do estabelecimento: plano, período e mídias.'}
        action={<Link className="btn btn-primary" to={`${base}/assinaturas/nova`}><IconPlus size={16} />Nova assinatura</Link>}
      />
      {error && <Notice kind="error">{error}</Notice>}
      <div className="stats">
        <StatCard icon={<IconPlayerPlay size={20} />} label="No ar" value={all.filter((c) => c.effectiveStatus === 'active').length} />
        <StatCard icon={<IconClockPause size={20} />} label="Pausadas" value={all.filter((c) => c.status === 'paused').length} />
        <StatCard
          icon={<IconHourglass size={20} />}
          label="Aguardando Aprovação"
          value={live.reduce((n, c) => n + (c.pieces?.pending ?? 0), 0)}
        />
        {isPartner && (
          <StatCard icon={<IconCash size={20} />} label="A receber" value={live.filter((c) => c.paymentStatus === 'pending').length} />
        )}
      </div>
      <div className="toolbar">
        <SearchInput value={q} onChange={setQ} placeholder="Assinatura, anunciante ou plano" />
      </div>
      <div className="list">
        {shown.map((c) => (
          <Link className="row" key={c.id} to={`${base}/assinaturas/${c.id}`}>
            {isPartner && c.advertiserName ? (
              <span className="avatar avatar-sm" aria-hidden="true">{initials(c.advertiserName)}</span>
            ) : (
              <div className="row-icon" aria-hidden="true"><IconReceipt size={18} /></div>
            )}
            <div className="row-main">
              <div className="sub-row-title">
                <strong>{isPartner ? c.advertiserName || c.name : c.name}</strong>
                {c.planName && <span className="chip chip-plan">Plano {c.planName}</span>}
                {isPartner && c.paymentStatus === 'pending' && c.status !== 'cancelled' && <span className="chip">Pagamento pendente</span>}
              </div>
              <div className="row-sub">
                {[
                  isPartner && c.name !== `${c.advertiserName} · ${c.planName}` ? c.name : null,
                  `${formatDate(c.startsAt)} a ${lastDay(c.endsAt)}`,
                  plural(c.pieces?.approved ?? 0, 'mídia no ar', 'mídias no ar'),
                  (c.pieces?.pending ?? 0) > 0 ? `${c.pieces!.pending} aguardando` : null,
                ].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="row-period" aria-hidden="true">
              <span>{periodText(c)}</span>
              <div className="meter"><span style={{ transform: `scaleX(${periodProgress(c)})` }} /></div>
            </div>
            <Badge status={c.effectiveStatus} />
          </Link>
        ))}
        {list !== null && shown.length === 0 && (
          <EmptyState icon={<IconReceipt size={28} />} title={q ? 'Nenhuma assinatura encontrada' : 'Nenhuma assinatura ainda'}>
            {!q && 'Crie a primeira escolhendo o anunciante e o plano.'}
          </EmptyState>
        )}
        {list === null && !error && <div className="row muted">Carregando…</div>}
      </div>
    </>
  );
}
