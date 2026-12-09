-- Página propia por pregunta (#17): /{idioma}/q/{slug} muestra la mejor búsqueda guardada de esa
-- pregunta. El slug sale de la pregunta tal como se escribió; no es único (repetir la búsqueda
-- crea otra fila con el mismo slug).
ALTER TABLE searches ADD COLUMN slug TEXT;
CREATE INDEX searches_by_slug ON searches (slug, created_at);
