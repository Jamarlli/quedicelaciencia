-- Límites por IP (#14): contadores por hora. La IP no se guarda: solo un hash con sal diaria.
CREATE TABLE rate_limits (
  window TEXT NOT NULL,           -- AAAA-MM-DDTHH (UTC)
  key TEXT NOT NULL,              -- SHA-256(sal del día + IP)
  kind TEXT NOT NULL,             -- 'search' | 'papers'
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (window, key, kind)
);
