-- Veredicto guardado para la galería de portada (#91): se calcula al aprobar la pregunta y al pintar
-- su página, así /api/gallery no tiene que leer los papers de cada pregunta.
ALTER TABLE searches ADD COLUMN verdict_label TEXT;
ALTER TABLE searches ADD COLUMN verdict_certainty TEXT;
ALTER TABLE searches ADD COLUMN verdict_relevant INTEGER;
