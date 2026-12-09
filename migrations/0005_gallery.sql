-- Indexación selectiva y galería (#18): una pregunta (slug) se indexa si alguna de sus búsquedas está
-- marcada `indexable`; en la galería de portada, `gallery` = 1 aprobada, -1 oculta, 0 sin revisar.
ALTER TABLE searches ADD COLUMN gallery INTEGER NOT NULL DEFAULT 0;
CREATE INDEX searches_by_flags ON searches (indexable, gallery);
