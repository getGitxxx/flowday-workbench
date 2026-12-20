-- Text extracted from searchable attachment types (txt/md/csv/json).
-- Filename search already works via attachments.filename ILIKE; this column
-- enables content search without moving binary data into Postgres.
ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS search_text TEXT;

-- Keep extracted text bounded for search and storage.
ALTER TABLE attachments
  ADD CONSTRAINT attachments_search_text_length
  CHECK (char_length(search_text) <= 200000) NOT VALID;
