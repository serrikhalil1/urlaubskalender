# Änderungen

Alle nennenswerten Änderungen am Urlaubskalender. Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/),
die Versionsnummern folgen [Semantic Versioning](https://semver.org/lang/de/).

## [1.1.1] - 2026-12-15

### Geändert

- Das Docker-Image basiert auf Node.js 26 (vorher 24). Die direkte Installation mit `install.sh` bleibt bei
  Node.js 24.
- helmet 9.0.0 (Sicherheits-Header der Anwendung).
- Die automatischen Tests laufen unter Node.js 24 und 26.
- Dependabot schlägt keine neuen Hauptversionen von PostgreSQL mehr vor, weil diese einen eigenen Umzug der Daten
  brauchen.

## [1.1.0] - 2026-12-15

### Hinzugefügt

- Tägliche automatische Sicherung der Datenbank: mit Docker im Ordner `backups`, ohne Docker in
  `/var/backups/urlaubskalender` (systemd-Timer). Die letzten 14 Sicherungen bleiben erhalten.
- Vor jedem Update wird die Datenbank gesichert; schlägt das fehl, wird das Update nicht durchgeführt.
- Docker: Mit einer https-Adresse holt Caddy das Zertifikat automatisch (abschaltbar mit `--own-proxy`).
- Docker: Eigene Anpassungen in `docker-compose.override.yml` bleiben bei Updates erhalten.
- Automatische Tests bei jedem Push und Pull Request auf GitHub.
- Dependabot meldet Updates für npm-Pakete, Docker-Images und GitHub Actions.
- `SECURITY.md` (vertrauliches Melden von Sicherheitslücken) und `CONTRIBUTING.md` (Ablauf einer Veröffentlichung).

### Geändert

- Installation und Updates laden die neueste veröffentlichte Version statt des Entwicklungsstands auf `main`.
  Der Installationsbefehl lautet jetzt
  `curl -fsSL https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/get.sh | sudo bash`.
- Docker: Das Programm-Image steht in jeder veröffentlichten `docker-compose.yml` mit fester Versionsnummer,
  die übrigen Images mit fester Prüfsumme.
- Die Zugriffsbegrenzung bei Anmeldung, Ersteinrichtung und Passwort-Links speichert die Fehlversuche in der
  Datenbank. Ein Neustart setzt die Zähler nicht mehr zurück.
- Abhängigkeiten aktualisiert: nodemailer 10.6.7, helmet 8.3.1.

### Sicherheit

- Docker: Container laufen schreibgeschützt, ohne unnötige Linux-Rechte (`cap_drop`, `no-new-privileges`) und mit
  Speichergrenze. Die Anwendung erhält das Datenbankpasswort nur noch als Teil von `DATABASE_URL`.
- GitHub Actions sind auf feste Commit-IDs festgelegt.

## [1.0.0] - 2026-12-15

Erste Veröffentlichung.

[1.1.1]: https://github.com/serrikhalil1/urlaubskalender/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/serrikhalil1/urlaubskalender/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/serrikhalil1/urlaubskalender/releases/tag/v1.0.0
