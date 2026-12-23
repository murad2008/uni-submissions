-- Referat mövzuları: avtomatik oxuma, önizləmə/təsdiq, 1 tələbə = 1 mövzu
-- Supabase SQL Editor-də icra edin (server başlayanda da avtomatik tətbiq olunur).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS referat_topics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    subject TEXT NOT NULL,
    topic_number INTEGER NOT NULL CHECK (topic_number > 0),
    topic_title TEXT NOT NULL,
    selected_by_fin TEXT,
    selected_by_name TEXT,
    selected_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Bir fəndə mövzu nömrəsi təkrarlanmasın
    CONSTRAINT uq_referat_subject_number UNIQUE (subject, topic_number),
    -- Bir tələbə bir fənndə 1-dən çox mövzu seçə bilməsin (NULL-lar çox ola bilər)
    CONSTRAINT uq_referat_one_per_subject UNIQUE (subject, selected_by_fin)
);

CREATE INDEX IF NOT EXISTS idx_referat_topics_subject ON referat_topics (subject, topic_number);
CREATE INDEX IF NOT EXISTS idx_referat_topics_fin ON referat_topics (selected_by_fin);
