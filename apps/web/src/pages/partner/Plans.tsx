import { IconArchive, IconArchiveOff, IconEdit, IconPlus, IconTags, IconTrash, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError } from '../../api';
import { FREQUENCY_LABEL, PERIOD_LABEL, centsToInput, parseMoney } from '../../format';
import { errorMessage } from '../../messages';
import type { FrequencyLevel, Plan } from '../../types';
import { PlanCard, type PlanView } from '../../PlanCard';
import { ChoiceCards, EmptyState, Field, IconButton, Notice, PageHeader } from '../../ui';

interface FormState {
  name: string; description: string; benefits: string[]; frequencyLevel: FrequencyLevel; maxVideos: string; maxImages: string;
  maxVideoSeconds: string; price: string; periodMonths: string;
}
const EMPTY: FormState = { name: '', description: '', benefits: [], frequencyLevel: 'low', maxVideos: '1', maxImages: '1', maxVideoSeconds: '30', price: '', periodMonths: '1' };

const fromPlan = (p: Plan): FormState => ({
  name: p.name, description: p.description, benefits: p.benefits ?? [], frequencyLevel: p.frequencyLevel, maxVideos: String(p.maxVideos), maxImages: String(p.maxImages),
  maxVideoSeconds: String(p.maxVideoSeconds), price: centsToInput(p.priceCents), periodMonths: String(p.periodMonths),
});

const byName = (a: Plan, b: Plan) => a.name.localeCompare(b.name);

const FREQUENCY_HINT: Record<FrequencyLevel, string> = {
  low: 'Aparece menos vezes na fila',
  medium: 'Equilíbrio entre preço e presença',
  high: 'Aparece mais vezes na fila',
};
const MAX_BENEFITS = 8;
const SUGGESTIONS = [
  'Anúncios 24/7',
  'Seu anúncio em todas as TVs do estabelecimento',
  'Mais de 1.000 pessoas por dia vendo seu anúncio',
  'Troque as mídias quando quiser',
  'Relatório de exibições',
];

/** The plan's selling points, in order. Suggestions fill the field so the partner can adjust numbers before adding. */
function BenefitsEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const full = value.length >= MAX_BENEFITS;
  function add() {
    const text = draft.trim();
    if (!text || full || value.includes(text)) return;
    onChange([...value, text]);
    setDraft('');
  }
  return (
    <fieldset className="form-section">
      <legend>Benefícios</legend>
      <p className="muted field-hint">O que faz o anunciante escolher este plano. Aparecem no card do plano, na ordem abaixo.</p>
      {value.length > 0 && (
        <ul className="benefit-list">
          {value.map((b, i) => (
            <li key={b}>
              <span>{b}</span>
              <button type="button" className="btn-icon" aria-label={`Remover benefício ${b}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <IconTrash size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="benefit-add">
        <input
          ref={inputRef}
          aria-label="Novo benefício"
          value={draft}
          maxLength={80}
          disabled={full}
          placeholder={full ? `Máximo de ${MAX_BENEFITS} benefícios` : 'Ex.: Mais de 10 TVs passando seu anúncio'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn" onClick={add} disabled={full || !draft.trim()}><IconPlus size={16} />Adicionar</button>
      </div>
      {!full && (
        <div className="benefit-suggestions" aria-label="Sugestões">
          {SUGGESTIONS.filter((s) => !value.includes(s)).map((s) => (
            <button key={s} type="button" className="suggestion" onClick={() => { setDraft(s); inputRef.current?.focus(); }}>{s}</button>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function Plans() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    api<{ plans: Plan[] }>('/api/partner/plans').then((r) => setPlans(r.plans)).catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    if (editing) formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [editing]);

  function open(target: Plan | 'new') {
    setEditing(target);
    setForm(target === 'new' ? EMPTY : fromPlan(target));
    if (target === 'new') setTab('active');
    setFormError(null);
  }

  async function toggleArchive(p: Plan) {
    try {
      const r = await api<{ plan: Plan }>(`/api/partner/plans/${p.id}/${p.active === false ? 'unarchive' : 'archive'}`, { method: 'POST' });
      setPlans((l) => l.map((x) => (x.id === p.id ? r.plan : x)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const priceCents = parseMoney(form.price);
    if (priceCents === undefined || (priceCents ?? 0) > 100_000_000) return setFormError('Valor inválido. Use o formato 300,00.');
    if (Number(form.maxVideos) + Number(form.maxImages) <= 0) return setFormError(errorMessage(new ApiError(400, 'invalid_limits')));
    setBusy(true);
    setFormError(null);
    const body: Record<string, unknown> = {
      name: form.name, frequencyLevel: form.frequencyLevel, maxVideos: Number(form.maxVideos), maxImages: Number(form.maxImages),
      maxVideoSeconds: Number(form.maxVideoSeconds), priceCents: priceCents ?? 0, periodMonths: Number(form.periodMonths),
    };
    if (editing !== 'new' || form.benefits.length) body.benefits = form.benefits;
    if (editing !== 'new' || form.description.trim()) body.description = form.description;
    try {
      if (editing === 'new') {
        const r = await api<{ plan: Plan }>('/api/partner/plans', { method: 'POST', body });
        setPlans((l) => [...l, r.plan].sort(byName));
      } else if (editing) {
        const r = await api<{ plan: Plan }>(`/api/partner/plans/${editing.id}`, { method: 'PATCH', body });
        setPlans((l) => l.map((x) => (x.id === r.plan.id ? r.plan : x)).sort(byName));
      }
      setEditing(null);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof FormState) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const active = plans.filter((p) => p.active !== false);
  const archived = plans.filter((p) => p.active === false);
  const shown = tab === 'active' ? active : archived;
  const preview: PlanView = {
    name: form.name.trim(), description: form.description.trim(), benefits: form.benefits, frequencyLevel: form.frequencyLevel,
    maxVideos: Number(form.maxVideos) || 0, maxImages: Number(form.maxImages) || 0, maxVideoSeconds: Number(form.maxVideoSeconds) || 0,
    priceCents: parseMoney(form.price) ?? 0, periodMonths: Number(form.periodMonths),
  };

  return (
    <>
      <PageHeader
        title="Planos de anúncio"
        subtitle="O que cada anunciante pode contratar: quantas mídias, com que frequência e por quanto."
        action={<IconButton className="btn btn-primary" icon={<IconPlus size={16} />} label="Novo plano" onClick={() => open('new')} />}
      />
      {error && <Notice kind="error">{error}</Notice>}

      {editing && (
        <form ref={formRef} className="panel plan-editor" onSubmit={submit} aria-labelledby="plan-editor-title">
          <div className="panel-head">
            <div className="panel-title">
              <h2 id="plan-editor-title">{editing === 'new' ? 'Novo plano' : `Editar ${editing.name}`}</h2>
              <p>Os anunciantes veem o plano como na prévia ao lado.</p>
            </div>
            <button className="btn-icon" type="button" aria-label="Fechar" onClick={() => setEditing(null)}><IconX size={18} /></button>
          </div>
          <div className="plan-editor-body">
            <div className="plan-editor-fields">
              {formError && <Notice kind="error">{formError}</Notice>}
              <fieldset className="form-section">
                <legend>Identificação</legend>
                <Field label="Nome do plano"><input value={form.name} onChange={set('name')} placeholder="Ex.: Ouro" required /></Field>
                <Field label="Descrição (aparece na página pública)">
                  <textarea rows={2} value={form.description} onChange={set('description')} placeholder="Ex.: Mais exibições no horário de pico" />
                </Field>
              </fieldset>
              <fieldset className="form-section">
                <legend>O que o plano cobre</legend>
                <div className="form-row-3">
                  <Field label="Vídeos"><input type="number" min={0} max={50} value={form.maxVideos} onChange={set('maxVideos')} required /></Field>
                  <Field label="Duração máx. do vídeo (s)">
                    <input type="number" min={5} max={300} value={form.maxVideoSeconds} onChange={set('maxVideoSeconds')} required disabled={form.maxVideos === '0'} />
                  </Field>
                  <Field label="Imagens"><input type="number" min={0} max={50} value={form.maxImages} onChange={set('maxImages')} required /></Field>
                </div>
              </fieldset>
              <BenefitsEditor value={form.benefits} onChange={(benefits) => setForm((f) => ({ ...f, benefits }))} />
              <ChoiceCards
                legend="Frequência"
                name="frequencyLevel"
                value={form.frequencyLevel}
                onChange={(v) => setForm((f) => ({ ...f, frequencyLevel: v }))}
                options={(['low', 'medium', 'high'] as const).map((l) => ({ value: l, label: FREQUENCY_LABEL[l], hint: FREQUENCY_HINT[l] }))}
              />
              <fieldset className="form-section">
                <legend>Preço</legend>
                <div className="form-row">
                  <Field label="Valor (R$)"><input inputMode="decimal" placeholder="300,00" value={form.price} onChange={set('price')} /></Field>
                  <Field label="Período">
                    <select value={form.periodMonths} onChange={set('periodMonths')}>
                      {Object.entries(PERIOD_LABEL).map(([m, label]) => <option key={m} value={m}>{label}</option>)}
                    </select>
                  </Field>
                </div>
                <p className="muted field-hint">Deixe o valor em branco para mostrar “Sob consulta”.</p>
              </fieldset>
              <div className="actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>{editing === 'new' ? 'Criar plano' : 'Salvar plano'}</button>
                <button className="btn" type="button" onClick={() => setEditing(null)}>Cancelar</button>
              </div>
            </div>
            <aside className="plan-preview" aria-label="Prévia do plano">
              <span className="plan-preview-label">Prévia</span>
              <PlanCard plan={preview} />
            </aside>
          </div>
        </form>
      )}

      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Situação">
          <button type="button" aria-pressed={tab === 'active'} onClick={() => setTab('active')}>Ativos <span className="tab-count">{active.length}</span></button>
          <button type="button" aria-pressed={tab === 'archived'} onClick={() => setTab('archived')}>Arquivados <span className="tab-count">{archived.length}</span></button>
        </div>
      </div>
      <div className="plan-grid">
        {shown.map((p) => (
          <PlanCard
            key={p.id}
            plan={p}
            off={p.active === false}
            actions={
              <>
                <IconButton icon={<IconEdit size={16} />} label="Editar" aria-label={`Editar ${p.name}`} onClick={() => open(p)} />
                <IconButton
                  icon={p.active === false ? <IconArchiveOff size={16} /> : <IconArchive size={16} />}
                  label={p.active === false ? 'Reativar' : 'Arquivar'}
                  aria-label={`${p.active === false ? 'Reativar' : 'Arquivar'} ${p.name}`}
                  onClick={() => toggleArchive(p)}
                />
              </>
            }
          />
        ))}
        {tab === 'active' && !editing && shown.length > 0 && (
          <button type="button" className="plan-add" onClick={() => open('new')}>
            <IconPlus size={22} aria-hidden="true" />
            Adicionar plano
          </button>
        )}
      </div>
      {shown.length === 0 && (
        <div className="list">
          <EmptyState icon={<IconTags size={28} />} title={tab === 'active' ? 'Nenhum plano ativo' : 'Nenhum plano arquivado'}>
            {tab === 'active' && 'Crie o primeiro plano para os anunciantes escolherem.'}
          </EmptyState>
        </div>
      )}
    </>
  );
}
