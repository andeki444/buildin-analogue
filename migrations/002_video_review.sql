ALTER TABLE documents
  ADD COLUMN review_at timestamptz,
  ADD COLUMN script_words integer,
  ADD CONSTRAINT documents_video_review_check CHECK (kind = 'video' OR review_at IS NULL),
  ADD CONSTRAINT documents_script_words_check CHECK (script_words IS NULL OR (kind = 'video' AND script_words >= 0));

CREATE INDEX documents_reviewed_video_idx ON documents (review_at DESC, id)
  WHERE kind = 'video' AND review_at IS NOT NULL AND script_words > 0;
