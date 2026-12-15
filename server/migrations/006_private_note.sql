-- Kurze private Notiz am eigenen Eintrag (z. B. „Nina krank“). Wie die Krank-Markierung sieht sie nur die Person
-- selbst; sie wirkt auf keine Regel und erscheint in keinem Protokoll. Nur nutzbar, wenn der Haupt-Admin private
-- Angaben in den Einstellungen freigegeben hat.
ALTER TABLE absences ADD COLUMN own_note text NOT NULL DEFAULT '' CHECK (char_length(own_note) <= 200);
