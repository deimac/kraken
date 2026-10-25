import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { expect, it } from 'vitest';

const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

it('0017 renames existing media to "Vídeo 01" / "Imagem 01", per subscription and type, in upload order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kraken-drizzle-'));
  await cp(fileURLToPath(new URL('../drizzle', import.meta.url)), dir, { recursive: true });
  const journalPath = join(dir, 'meta/_journal.json');
  const full = await readFile(journalPath, 'utf8');
  const journal = JSON.parse(full) as { entries: { tag: string }[] };
  journal.entries = journal.entries.filter((e) => e.tag < '0017');
  await writeFile(journalPath, JSON.stringify(journal));

  const client = new PGlite();
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: dir });
  const [P, PLAN, ADV, C1, C2] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];
  const media = (n: number, c: string, type: 'video' | 'image', name: string, minute: number) =>
    `insert into media (id, partner_id, campaign_id, storage_key, media_type, mime, size_bytes, sha256, display_seconds, original_name, created_at)
     values ('${id(n)}', '${P}', '${c}', 'k/${n}', '${type}', 'x', 10, 'x', ${type === 'image' ? 10 : 'null'}, '${name}',
             '2026-01-01T00:${String(minute).padStart(2, '0')}:00Z');`;
  await client.exec(`
    insert into partners (id, name, slug) values ('${P}', 'A', 'a');
    insert into plans (id, partner_id, name, frequency_level, price_cents) values ('${PLAN}', '${P}', 'Ouro', 'high', 30000);
    insert into advertisers (id, partner_id, name, source) values ('${ADV}', '${P}', 'Loja', 'manual');
    insert into campaigns (id, partner_id, advertiser_id, plan_id, kind, name, starts_at, ends_at, status, frequency_level)
      values ('${C1}', '${P}', '${ADV}', '${PLAN}', 'commercial', 'A', now(), now() + interval '1 day', 'active', 'high'),
             ('${C2}', '${P}', '${ADV}', '${PLAN}', 'commercial', 'B', now(), now() + interval '1 day', 'active', 'high');
    ${media(10, C1, 'video', 'WhatsApp Video 2026.mp4', 2)}
    ${media(11, C1, 'video', 'final_FINAL.mp4', 1)}
    ${media(12, C1, 'image', 'IMG_9921.png', 3)}
    ${media(13, C2, 'video', 'x.mp4', 4)}
  `);

  await writeFile(journalPath, full);
  await migrate(db, { migrationsFolder: dir });

  const { rows } = await client.query<{ id: string; original_name: string }>('select id, original_name from media order by id');
  expect(rows.map((r) => r.original_name)).toEqual(['Vídeo 02', 'Vídeo 01', 'Imagem 01', 'Vídeo 01']);
}, 60_000);
