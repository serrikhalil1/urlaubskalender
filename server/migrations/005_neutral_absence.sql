-- Die Anwendung speichert keinen Grund „krank“ mehr. Aus der Art „Krankheit“ wird die neutrale Art „abwesend“ (absent):
-- zählt nicht aufs Kontingent, nennt keinen Grund und sieht für Kollegen aus wie jeder private Eintrag.
-- Wer möchte, kann einen solchen Eintrag nur für sich als krank markieren (marked_sick) – sofern der Haupt-Admin das
-- in den Einstellungen freigegeben hat. Die Markierung wirkt auf keine Regel und erscheint in keinem Protokoll.
ALTER TABLE absences DROP CONSTRAINT absences_type_check;
UPDATE absences SET type = 'absent', vis_dept = 'busy', vis_company = 'busy' WHERE type = 'sick';
ALTER TABLE absences ADD CONSTRAINT absences_type_check CHECK (type IN ('vacation','absent','homeoffice','business_trip','special_leave','overtime'));
ALTER TABLE absences ADD COLUMN marked_sick boolean NOT NULL DEFAULT false;
-- Im Protokoll standen Krankmeldungen als 'sick' oder (seit der Abschirmung) als 'busy'
UPDATE audit_log SET details = jsonb_set(details, '{type}', '"absent"') WHERE details->>'type' IN ('sick', 'busy');
UPDATE audit_log SET details = jsonb_set(details, '{before,type}', '"absent"') WHERE details->'before'->>'type' IN ('sick', 'busy');
