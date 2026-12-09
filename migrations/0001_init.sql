-- Esquema inicial (#11). Sin datos personales.

-- Una búsqueda: la pregunta y su plan (consultas, grupos, disciplina)
CREATE TABLE searches (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  question_en TEXT,
  -- Pregunta normalizada (inglés, minúsculas, sin signos): clave de la caché (#12)
  question_norm TEXT NOT NULL,
  plan TEXT NOT NULL,             -- JSON: Plan
  phase TEXT NOT NULL DEFAULT 'quick',
  indexable INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,    -- ms desde epoch
  updated_at INTEGER NOT NULL
);
CREATE INDEX searches_by_norm ON searches (question_norm, created_at);

-- Papers por clave canónica (doi:…, pmid:…, pmcid:…, title:…)
CREATE TABLE papers (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,             -- JSON: Paper
  updated_at INTEGER NOT NULL
);

-- Clasificación de Jev de un paper para una pregunta (reutilizable por la caché de #12)
CREATE TABLE classifications (
  paper_key TEXT NOT NULL,
  question_norm TEXT NOT NULL,
  model TEXT NOT NULL,
  human_focus INTEGER NOT NULL,
  data TEXT NOT NULL,             -- JSON: Classification
  created_at INTEGER NOT NULL,
  PRIMARY KEY (paper_key, question_norm, model, human_focus)
);

-- Papers analizados en cada búsqueda, en orden de análisis
CREATE TABLE search_papers (
  search_id TEXT NOT NULL,
  paper_key TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (search_id, paper_key)
);
CREATE INDEX search_papers_by_search ON search_papers (search_id, position);

-- Uso diario por proveedor (#13): peticiones, tokens y coste estimado
CREATE TABLE usage (
  day TEXT NOT NULL,              -- AAAA-MM-DD (UTC)
  provider TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);

-- Comentarios de los usuarios (#19)
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  search_id TEXT,
  kind TEXT NOT NULL,
  message TEXT,
  created_at INTEGER NOT NULL
);
