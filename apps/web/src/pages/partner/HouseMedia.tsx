import {
  IconArrowDown, IconArrowUp, IconArrowsShuffle, IconChartBar, IconCloudUpload, IconListNumbers, IconPhoto, IconPlayerPause,
  IconPlayerPlay, IconSettings, IconTrash, IconUpload, IconVideo,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { api } from '../../api';
import { FREQUENCY_LABEL, pieceName } from '../../format';
import { errorMessage } from '../../messages';
import type { FrequencyLevel, HouseData, HouseSettings, Piece } from '../../types';
import { ChoiceCards, ConfirmDialog, Field, IconButton, Notice, PageHeader, Panel } from '../../ui';

const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4';

const FREQUENCY_HINT: Record<FrequencyLevel, string> = {
  low: 'Como um plano de frequência baixa',
  medium: 'Como um plano de frequência média',
  high: 'Como um plano de frequência alta',
};

/**
 * The partner's own media: uploaded here, always approved, and played in the TV queue alongside the subscriptions as
 * one more group, with the frequency and order the partner picks.
 */
export function HouseMedia() {
  const [data, setData] = useState<HouseData | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [uploads, setUploads] = useState<{ name: string; ok: boolean; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [seconds, setSeconds] = useState('10');
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState<Piece | null>(null);
  const closeRemove = useCallback(() => setRemoving(null), []);

  const load = useCallback(
    () => api<HouseData>('/api/partner/house').then(setData).catch((e) => setMsg({ kind: 'error', text: errorMessage(e) })),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function saveSettings(patch: Partial<HouseSettings>) {
    if (!data) return;
    setData({ ...data, house: { ...data.house, ...patch } });
    setSaved(false);
    setMsg(null);
    try {
      const r = await api<{ house: HouseSettings }>('/api/partner/house', { method: 'PATCH', body: patch });
      setData((d) => (d ? { ...d, house: r.house } : d));
      setSaved(true);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
      void load();
    }
  }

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

  async function upload(files: File[]) {
    if (!files.length || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setUploads([]);
    const results: { name: string; ok: boolean; text: string }[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      const query = file.type.startsWith('image/') && seconds.trim() ? `?displaySeconds=${encodeURIComponent(seconds.trim())}` : '';
      try {
        await api(`/api/partner/house/media${query}`, { method: 'POST', form });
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

  const drop = {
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
  };

  if (!data) return msg ? <Notice kind="error">{msg.text}</Notice> : <div className="muted">Carregando…</div>;
  const { house, media, totalPlays } = data;
  const live = media.filter((m) => m.status === 'approved').length;
  const paused = media.length - live;
  const inSequence = house.mediaOrder === 'sequence';

  return (
    <>
      <PageHeader
        title="Minhas Mídias"
        subtitle="Vídeos e imagens do seu estabelecimento, sem limite, passando nas TVs junto com os anúncios dos assinantes."
      />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      <section className="sub-hero house-hero" aria-label="Resumo">
        <div className="house-switch-row">
          <label className="switch">
            <input type="checkbox" checked={house.active} onChange={(e) => saveSettings({ active: e.target.checked })} />
            <span className="switch-track" aria-hidden="true"><span /></span>
            <span className="switch-text">
              <strong>Exibir minhas mídias nas TVs</strong>
              <span>{house.active ? 'Ligado: suas mídias entram na fila de anúncios.' : 'Desligado: só os anúncios dos assinantes passam nas TVs.'}</span>
            </span>
          </label>
          {saved && <span className="saved-hint" role="status">Salvo</span>}
        </div>
        <div className="cover">
          <div className="cover-item">
            <span className="cover-label"><IconPlayerPlay size={16} aria-hidden="true" />No ar</span>
            <strong className="cover-value">{house.active ? live : 0}</strong>
            <span className="cover-hint">{paused > 0 ? `${paused} ${paused === 1 ? 'pausada' : 'pausadas'}` : `${media.length} no total`}</span>
          </div>
          <div className="cover-item">
            <span className="cover-label"><IconSettings size={16} aria-hidden="true" />Frequência</span>
            <strong className="cover-value">{FREQUENCY_LABEL[house.frequencyLevel]}</strong>
            <span className="cover-hint">{inSequence ? 'em sequência' : 'em ordem aleatória'}</span>
          </div>
          <div className="cover-item">
            <span className="cover-label"><IconChartBar size={16} aria-hidden="true" />Exibições</span>
            <strong className="cover-value">{totalPlays.toLocaleString('pt-BR')}</strong>
            <span className="cover-hint">contadas pelas TVs</span>
          </div>
        </div>
      </section>

      <Panel
        title="Como entram na fila"
        description="Suas mídias contam como um bloco na fila das TVs: subir mais mídias não tira espaço dos assinantes, só varia o que aparece."
        icon={<IconSettings size={18} />}
      >
        <div className="settings-stack house-settings">
          <ChoiceCards<FrequencyLevel>
            legend="Frequência"
            name="frequency"
            value={house.frequencyLevel}
            onChange={(frequencyLevel) => saveSettings({ frequencyLevel })}
            options={(['low', 'medium', 'high'] as const).map((l) => ({ value: l, label: FREQUENCY_LABEL[l], hint: FREQUENCY_HINT[l] }))}
          />
          <ChoiceCards<HouseSettings['mediaOrder']>
            legend="Ordem"
            name="order"
            value={house.mediaOrder}
            onChange={(mediaOrder) => saveSettings({ mediaOrder })}
            options={[
              { value: 'sequence', label: 'Em sequência', hint: 'Na ordem que você definir abaixo', icon: <IconListNumbers size={18} /> },
              { value: 'random', label: 'Aleatória', hint: 'Embaralhadas a cada rodada', icon: <IconArrowsShuffle size={18} /> },
            ]}
          />
        </div>
      </Panel>

      <section className={`media-panel${dragging ? ' is-dragging' : ''}`} aria-labelledby="house-media-title" {...drop}>
        <div className="media-head">
          <div>
            <h2 id="house-media-title">Mídias</h2>
            <p className="muted">Entram no ar na hora, sem aprovação. Imagens JPEG, PNG ou WebP; vídeos MP4 (H.264).</p>
          </div>
          <div className="media-send">
            <Field label="Segundos por imagem">
              <input type="number" min={1} max={3600} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
            </Field>
            <label className={`btn btn-primary${busy ? ' is-busy' : ''}`}>
              <IconUpload size={16} />
              Enviar Mídia
              <input ref={fileRef} className="visually-hidden" type="file" multiple accept={ACCEPT} onChange={pickFiles} disabled={busy} />
            </label>
          </div>
        </div>

        {uploads.length > 0 && (
          <ul className="upload-results">
            {uploads.map((u, i) => (
              <li key={i} className={u.ok ? 'ok' : 'error'}>{u.name}: {u.text}</li>
            ))}
          </ul>
        )}

        {media.length === 0 ? (
          <button type="button" className="dropzone" onClick={() => fileRef.current?.click()} disabled={busy}>
            <IconCloudUpload size={36} aria-hidden="true" />
            <strong>Envie a primeira mídia do seu estabelecimento</strong>
            <span>Promoções, avisos, horários, novidades. Arraste os arquivos para cá ou clique para escolher.</span>
          </button>
        ) : (
          <div className="media-grid">
            {media.map((p, i) => {
              const label = pieceName(p);
              const isPaused = p.status === 'paused';
              return (
                <article className={`media-card${isPaused ? ' media-paused' : ''}`} key={p.id}>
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
                    {inSequence && <span className="media-position" aria-label={`Posição ${i + 1}`}>{i + 1}</span>}
                  </div>
                  <div className="media-body">
                    <div className="media-name">
                      <strong title={label}>{label}</strong>
                      <span className={`chip ${isPaused ? 'chip-paused' : 'chip-approved'}`}>{isPaused ? 'Pausada' : 'No ar'}</span>
                    </div>
                    {p.mediaType === 'video' && (
                      <span className="muted" title={p.tvError ?? undefined}>
                        {p.tvReady ? 'Otimizado para TV' : p.tvError ? 'Otimização para TV falhou (toca o original)' : 'Otimizando para TV…'}
                      </span>
                    )}
                    <div className="actions">
                      {inSequence && (
                        <>
                          <button type="button" className="btn btn-square" aria-label={`Subir ${label}`} disabled={busy || i === 0}
                            onClick={() => run(() => api(`/api/partner/house/media/${p.id}/move`, { method: 'POST', body: { direction: 'up' } }))}>
                            <IconArrowUp size={16} />
                          </button>
                          <button type="button" className="btn btn-square" aria-label={`Descer ${label}`} disabled={busy || i === media.length - 1}
                            onClick={() => run(() => api(`/api/partner/house/media/${p.id}/move`, { method: 'POST', body: { direction: 'down' } }))}>
                            <IconArrowDown size={16} />
                          </button>
                        </>
                      )}
                      <IconButton
                        icon={isPaused ? <IconPlayerPlay size={16} /> : <IconPlayerPause size={16} />}
                        label={isPaused ? 'Ativar' : 'Pausar'}
                        aria-label={`${isPaused ? 'Ativar' : 'Pausar'} ${label}`}
                        disabled={busy}
                        onClick={() => run(() => api(`/api/partner/house/media/${p.id}/${isPaused ? 'resume' : 'pause'}`, { method: 'POST' }))}
                      />
                      <IconButton icon={<IconTrash size={16} />} label="Remover" aria-label={`Remover ${label}`} className="btn btn-danger" disabled={busy}
                        onClick={() => setRemoving(p)} />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {dragging && <div className="drop-hint" aria-hidden="true"><IconCloudUpload size={32} />Solte para enviar</div>}
      </section>

      <ConfirmDialog
        open={removing !== null}
        title="Remover mídia"
        confirmLabel="Remover"
        danger
        busy={busy}
        onCancel={closeRemove}
        onConfirm={() => {
          const p = removing;
          closeRemove();
          if (p) void run(() => api(`/api/partner/house/media/${p.id}/remove`, { method: 'POST' }), `${pieceName(p)} removida.`);
        }}
      >
        {removing && `${pieceName(removing)} sai das TVs e da lista. Para só tirar do ar por um tempo, use Pausar.`}
      </ConfirmDialog>
    </>
  );
}
