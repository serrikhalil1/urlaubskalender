-- Genehmigung von Urlaub (nur wirksam, wenn der Haupt-Admin sie in den Einstellungen einschaltet):
-- 'pending' = beantragt, 'approved' = gültig, 'rejected' = abgelehnt. Abgelehnte Einträge zählen nirgends mit;
-- sie bleiben nur stehen, damit die Person die Ablehnung und ihre Begründung sieht.
ALTER TABLE absences ADD COLUMN status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','pending','rejected'));
ALTER TABLE absences ADD COLUMN decided_by bigint REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE absences ADD COLUMN decided_at timestamptz;
ALTER TABLE absences ADD COLUMN decision_note text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 300);
CREATE INDEX absences_pending_idx ON absences (user_id) WHERE status = 'pending';
