-- «Esta clasificación está mal» (#19): qué paper, en qué pregunta, qué dijo Jev (lo lee el servidor
-- de D1, no lo manda el navegador) y qué debería ser. Sin datos personales.
ALTER TABLE feedback ADD COLUMN paper_key TEXT;
ALTER TABLE feedback ADD COLUMN question_norm TEXT;
ALTER TABLE feedback ADD COLUMN original TEXT;      -- JSON: Classification guardada
ALTER TABLE feedback ADD COLUMN suggested TEXT;     -- respuesta propuesta o «not_relevant»
CREATE INDEX feedback_by_date ON feedback (created_at);
