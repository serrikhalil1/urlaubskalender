-- Gruppen von Abteilungen (z. B. ein Stockwerk): Wer in derselben Gruppe arbeitet, sieht die Einträge der anderen
-- so, wie sie sonst nur die eigene Abteilung sieht. Gruppen wirken im Hintergrund und erscheinen nicht im Kalender.
CREATE TABLE department_groups (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX department_groups_name_key ON department_groups (lower(name));
ALTER TABLE departments ADD COLUMN group_id bigint REFERENCES department_groups(id) ON DELETE SET NULL;
CREATE INDEX departments_group_idx ON departments (group_id);
