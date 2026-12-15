-- Sichtbarkeit vereinfacht: Je Abteilung und übrige Firma ist ein Eintrag öffentlich ('type', die Art ist sichtbar)
-- oder privat ('busy', nur „abwesend“). Die frühere Stufe „nichts“ ('hidden') entfällt und wird zu privat.
UPDATE users SET vis_dept = 'busy' WHERE vis_dept = 'hidden';
UPDATE users SET vis_company = 'busy' WHERE vis_company = 'hidden';
UPDATE absences SET vis_dept = 'busy' WHERE vis_dept = 'hidden';
UPDATE absences SET vis_company = 'busy' WHERE vis_company = 'hidden';
