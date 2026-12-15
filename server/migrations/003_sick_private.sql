-- Krankmeldungen sind immer privat: Außer der Person selbst sieht jeder nur „abwesend“ – auch Teamleitung und
-- Haupt-Admin. Bestehende Einträge und das Änderungsprotokoll werden entsprechend angepasst.
UPDATE absences SET vis_dept = 'busy', vis_company = 'busy' WHERE type = 'sick';
UPDATE audit_log SET details = jsonb_set(details, '{type}', '"busy"') WHERE details->>'type' = 'sick';
UPDATE audit_log SET details = jsonb_set(details, '{before,type}', '"busy"') WHERE details->'before'->>'type' = 'sick';
