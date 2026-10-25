-- Media get standard names ("Vídeo 01", "Imagem 02") instead of the uploaded file name, numbered per type within the subscription in upload order.
UPDATE "media" AS m
SET "original_name" = (CASE WHEN m."media_type" = 'video' THEN 'Vídeo ' ELSE 'Imagem ' END) || lpad(r.n::text, 2, '0')
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "campaign_id", "media_type" ORDER BY "created_at", "id") AS n
  FROM "media"
) AS r
WHERE r."id" = m."id";
