ALTER TABLE documents ADD COLUMN stage text NOT NULL DEFAULT 'scripts';
UPDATE documents SET stage='review' WHERE review_at IS NOT NULL;
ALTER TABLE documents ADD CONSTRAINT valid_video_stage CHECK (
  stage IN ('scripts','review','shooting','editing','completed')
  AND (kind='video' OR stage='scripts')
  AND ((stage='scripts') = (review_at IS NULL))
);
ALTER TABLE documents ADD COLUMN is_note boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT note_document CHECK (NOT is_note OR kind='document');
ALTER TABLE ideas ADD COLUMN revision integer NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
