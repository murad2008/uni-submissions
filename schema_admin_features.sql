-- Migration for admin panel features (run in Supabase SQL Editor)
-- Safe to re-run.

ALTER TABLE students ADD COLUMN IF NOT EXISTS group_name TEXT;
ALTER TABLE students ADD COLUMN IF NOT EXISTS is_starred BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE subjects ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS allowed_word_ext TEXT NOT NULL DEFAULT '.doc,.docx,.pdf';
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS allowed_slide_ext TEXT NOT NULL DEFAULT '.ppt,.pptx,.pdf';

CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    action TEXT NOT NULL, -- upload | replace | delete | admin_delete | cleanup
    actor_role TEXT NOT NULL, -- student | admin
    actor_name TEXT,
    student_id UUID REFERENCES students(id) ON DELETE SET NULL,
    subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
    submission_id UUID,
    file_type TEXT,
    file_name TEXT,
    details TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_subject ON audit_logs(subject_id);
CREATE INDEX IF NOT EXISTS idx_students_group_name ON students(group_name);
