-- Fehlversuche für die Zugriffsbegrenzung (Anmeldung, Ersteinrichtung, Passwort-Links). Sie stehen in der Datenbank,
-- damit ein Neustart der Anwendung die Zähler nicht zurücksetzt. Alte Einträge entfernt das stündliche Aufräumen.
CREATE TABLE rate_limit_hits (
  key text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_limit_hits_key_at ON rate_limit_hits (key, at);
