CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  hits integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX rate_limits_expiry_idx ON rate_limits (expires_at);

CREATE TYPE member_role AS ENUM ('owner', 'admin', 'editor', 'viewer');
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE members (
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role member_role NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX members_user_idx ON members (user_id);
CREATE UNIQUE INDEX members_owner_idx ON members (workspace_id) WHERE role = 'owner';

CREATE TABLE invites (
  token_hash text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  email text NOT NULL,
  role member_role NOT NULL CHECK (role <> 'owner'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  trashed_at timestamptz,
  UNIQUE(id, workspace_id)
);
CREATE INDEX projects_workspace_idx ON projects (workspace_id, position);

CREATE TABLE folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  parent_id uuid,
  name text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  trashed_at timestamptz,
  UNIQUE(id, project_id),
  FOREIGN KEY(parent_id, project_id) REFERENCES folders(id, project_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX folders_project_idx ON folders (project_id, parent_id, position);

CREATE TYPE document_kind AS ENUM ('document', 'screenplay', 'video');
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  folder_id uuid,
  parent_id uuid,
  title text NOT NULL,
  kind document_kind NOT NULL,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  trashed_at timestamptz,
  content_text text NOT NULL DEFAULT '',
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || content_text) || to_tsvector('russian', title || ' ' || content_text)) STORED,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, project_id),
  FOREIGN KEY(folder_id, project_id) REFERENCES folders(id, project_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(parent_id, project_id) REFERENCES documents(id, project_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX documents_project_idx ON documents (project_id, folder_id, parent_id, position);
CREATE INDEX documents_search_idx ON documents USING gin (search_vector);

CREATE VIEW folder_state AS
WITH RECURSIVE tree AS (
  SELECT f.*, COALESCE(f.archived_at,p.archived_at) AS effective_archive, COALESCE(f.trashed_at,p.trashed_at) AS effective_trash
  FROM folders f JOIN projects p ON p.id=f.project_id WHERE f.parent_id IS NULL
  UNION ALL
  SELECT f.*, COALESCE(f.archived_at,t.effective_archive), COALESCE(f.trashed_at,t.effective_trash)
  FROM folders f JOIN tree t ON f.parent_id=t.id
)
SELECT * FROM tree;

CREATE VIEW document_state AS
WITH RECURSIVE tree AS (
  SELECT d.id,d.project_id,COALESCE(d.archived_at,f.effective_archive,p.archived_at) AS effective_archive,
    COALESCE(d.trashed_at,f.effective_trash,p.trashed_at) AS effective_trash
  FROM documents d JOIN projects p ON p.id=d.project_id LEFT JOIN folder_state f ON f.id=d.folder_id
  WHERE d.parent_id IS NULL
  UNION ALL
  SELECT d.id,d.project_id,COALESCE(d.archived_at,t.effective_archive),COALESCE(d.trashed_at,t.effective_trash)
  FROM documents d JOIN tree t ON d.parent_id=t.id
)
SELECT * FROM tree;

CREATE TABLE document_preferences (
  document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  favorite boolean NOT NULL DEFAULT false,
  last_opened_at timestamptz,
  PRIMARY KEY (document_id, user_id)
);

CREATE TABLE document_states (
  document_id uuid PRIMARY KEY REFERENCES documents ON DELETE CASCADE,
  snapshot bytea NOT NULL,
  snapshot_revision integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 0,
  last_version_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE document_updates (
  document_id uuid NOT NULL REFERENCES document_states ON DELETE CASCADE,
  revision integer NOT NULL,
  data bytea NOT NULL,
  PRIMARY KEY (document_id, revision)
);
CREATE TABLE update_receipts (
  document_id uuid NOT NULL REFERENCES document_states ON DELETE CASCADE,
  update_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  digest text NOT NULL,
  revision integer NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, user_id, update_id)
);
CREATE INDEX receipts_expiry_idx ON update_receipts (received_at);
CREATE TABLE document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  revision integer NOT NULL,
  label text NOT NULL,
  snapshot bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX versions_document_idx ON document_versions (document_id, created_at DESC);

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users,
  parent_id uuid,
  body text NOT NULL,
  anchor jsonb,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, document_id),
  FOREIGN KEY(parent_id, document_id) REFERENCES comments(id, document_id) ON DELETE CASCADE
);
CREATE INDEX comments_document_idx ON comments (document_id, created_at);

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES users,
  name text NOT NULL,
  mime text NOT NULL,
  data bytea NOT NULL CHECK (octet_length(data) <= 8388608),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_workspace_idx ON files (workspace_id);

CREATE TYPE idea_status AS ENUM ('new','developing','approved','produced','archived');
CREATE TABLE ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  project_id uuid,
  assignee_id uuid,
  image_url text,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status idea_status NOT NULL DEFAULT 'new',
  tags text[] NOT NULL DEFAULT '{}',
  document_id uuid REFERENCES documents ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(project_id, workspace_id) REFERENCES projects(id, workspace_id)
);
CREATE INDEX ideas_workspace_idx ON ideas (workspace_id, updated_at DESC);
