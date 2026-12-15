# Urlaubskalender

Web-Anwendung für Urlaub und Abwesenheiten in einer Firma mit mehreren Abteilungen und Standorten.
Jeder trägt seine Abwesenheiten selbst ein und bestimmt, was andere davon sehen. Ob Urlaub genehmigt werden muss
und ob Resturlaub ins Folgejahr übergeht, stellt der Haupt-Admin ein (ab Werk beides aus).
Teamleiter verwalten ihre Abteilung, ein Haupt-Admin die firmenweiten Einstellungen.

Technik: Node.js mit Express, PostgreSQL, Oberfläche in HTML/CSS/JavaScript ohne Build-Schritt.

## Installation

### Voraussetzungen

- Einen Rechner mit **Linux**, der dauerhaft läuft, zum Beispiel einen kleinen Server, einen Mini-PC, einen
  Raspberry Pi oder einen Container auf einem Proxmox-Server. Geeignet sind **Debian**, **Ubuntu** und
  **Raspberry Pi OS**.
- Einen Zugang zu diesem Rechner mit Administratorrechten (Terminal oder SSH).
- Internet auf dem Rechner, damit die nötigen Programme geladen werden können.

### In 4 Schritten

**1. Terminal öffnen.** Am Rechner selbst oder per SSH von einem anderen Rechner aus, zum Beispiel
`ssh benutzer@192.168.0.20`.

**2. Den passenden Befehl einfügen und mit Enter bestätigen.**

Als normaler Benutzer (die Eingabeaufforderung endet mit `$`):

```bash
curl -fsSL https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/get.sh | sudo bash
```

Als `root` angemeldet (die Eingabeaufforderung endet mit `#`, zum Beispiel in einem Proxmox-Container):

```bash
curl -fsSL https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/get.sh | bash
```

> Meldet der Rechner `curl: Befehl nicht gefunden`, zuerst `apt install -y curl` eingeben (als normaler Benutzer
> mit `sudo` davor).
>
> In den folgenden Befehlen gilt dasselbe: Als `root` entfällt das `sudo` am Anfang.

**3. Die Fragen beantworten.** Im Zweifel einfach Enter drücken, die Vorschläge passen meistens:

| Frage | Eingabe |
|---|---|
| Wie soll der Urlaubskalender laufen? | **Enter** (Docker, empfohlen) |
| Docker / Programm jetzt installieren? | **j** und Enter |
| Adresse, unter der alle die Anwendung aufrufen | **Enter** (Vorschlag übernehmen) |

Das dauert ein paar Minuten. Am Ende steht zum Beispiel:

```
==> Fertig
    Im Browser öffnen: http://192.168.0.20:3000
    Ersteinrichtung: http://192.168.0.20:3000/setup
    Einrichtungs-Code: K7PM-2XQD-9FRT
```

**4. Im Browser einrichten.** Die angezeigte Adresse auf einem beliebigen Rechner im selben Netz öffnen, den
**Einrichtungs-Code** eingeben und den ersten **Haupt-Admin** anlegen. Danach unter „Einstellungen“ Standorte,
Abteilungen und Benutzer eintragen. Fertig.

### Häufige Fragen

**Wie wird auf eine neue Version aktualisiert?**
Denselben Befehl aus Schritt 2 noch einmal ausführen. Vorher wird die Datenbank automatisch gesichert; Einstellungen
und Daten bleiben erhalten. Was sich in einer Version geändert hat, steht in [CHANGELOG.md](CHANGELOG.md).

**Der Einrichtungs-Code ist verloren gegangen.**
Mit Docker: `sudo /opt/urlaubskalender/docker-setup.sh --code`
Ohne Docker: `sudo /opt/urlaubskalender/install.sh --code`

**Die Seite lässt sich nicht öffnen.**
Läuft der Rechner? Ist die Adresse richtig geschrieben (mit `http://` und `:3000` am Ende)? Ist der Rechner, auf dem
der Browser läuft, im selben Netz?

**Wo liegen die Daten, und wie werden sie gesichert?**
In der Datenbank auf dem Rechner. Sie wird jeden Tag automatisch gesichert, die letzten 14 Sicherungen bleiben:
mit Docker im Ordner `/opt/urlaubskalender/backups`, ohne Docker in `/var/backups/urlaubskalender`. Diese Ordner
liegen auf demselben Rechner; gegen einen Defekt hilft nur eine Kopie an einem anderen Ort, zum Beispiel über die
Sicherung in der Anwendung unter „Einstellungen → Sicherung“. Zusätzlich die Datei `/opt/urlaubskalender/.env`
aufbewahren (siehe [Datensicherung](#datensicherung)).

**Lässt sich der Urlaubskalender aus dem Internet erreichbar machen?**
Ja, aber nur verschlüsselt über HTTPS. Ohne HTTPS gehen Passwörter unverschlüsselt durchs Netz; dann bitte nur im
eigenen Netz betreiben. Mit Docker genügt es, bei der Adressfrage eine https-Adresse mit eigener Domain einzugeben
(zum Beispiel `https://urlaub.example.de`): Das Zertifikat wird dann automatisch geholt. Voraussetzung ist, dass die
Domain auf den Rechner zeigt und die Ports 80 und 443 aus dem Internet erreichbar sind. Ohne Docker siehe
[Reverse Proxy](#reverse-proxy).

### Für Fortgeschrittene: Docker von Hand

Für Server und NAS mit Docker (zum Beispiel Synology, QNAP, Unraid). Gebraucht werden nur
[`docker-compose.yml`](docker-compose.yml) und [`docker-setup.sh`](docker-setup.sh):

```bash
mkdir urlaubskalender && cd urlaubskalender
curl -fsSLO https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/docker-compose.yml
curl -fsSLO https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/docker-setup.sh
chmod +x docker-setup.sh
sudo ./docker-setup.sh
```

Das Skript legt die Datei `.env` mit der Adresse und zufälligen Passwörtern an, lädt das fertige Programm
(`ghcr.io/serrikhalil1/urlaubskalender` in der Version des Release) und eine PostgreSQL-Datenbank und startet beides.
Die Daten liegen im Docker-Volume `urlaubskalender_db-data`, die täglichen Sicherungen im Ordner `backups`.

| Aufgabe | Befehl |
|---|---|
| Neue Version holen (sichert vorher die Datenbank) | `sudo ./docker-setup.sh --update` |
| Einrichtungs-Code erneut anzeigen | `sudo ./docker-setup.sh --code` |
| Meldungen ansehen | `sudo docker compose logs -f app` |
| Anhalten / wieder starten | `sudo docker compose stop` / `sudo docker compose start` |
| Sicherung von Hand | `sudo docker compose exec -T db pg_dump -U urlaubskalender -Fc urlaubskalender > backups/hand.dump` |
| Sicherung einspielen | `sudo docker compose stop app`, dann `sudo docker compose exec -T db pg_restore -U urlaubskalender -d urlaubskalender --clean --if-exists < backups/DATEI.dump`, dann `sudo docker compose start app` |

Eigene Anpassungen (zum Beispiel ein anderer Ordner für Sicherungen) gehören in eine Datei
`docker-compose.override.yml` daneben; `docker-compose.yml` wird bei jedem Update ersetzt.

Die Container laufen schreibgeschützt und ohne unnötige Rechte. Mit einer https-Adresse startet zusätzlich
[Caddy](https://caddyserver.com/) und holt das Zertifikat; wer schon einen eigenen Reverse Proxy hat, richtet mit
`sudo ./docker-setup.sh --own-proxy` ein (dann lauscht die Anwendung nur auf `127.0.0.1:3000`).

Ohne Terminal (zum Beispiel in der Oberfläche eines NAS) die Datei `docker-compose.yml` als Projekt anlegen und
daneben eine Datei `.env` mit diesen Werten speichern (die Passwörter durch eigene, lange Zufallswerte ersetzen,
nur Buchstaben und Ziffern):

```
BASE_URL=http://192.168.0.20:3000
PORT=3000
APP_SECRET=mindestens-32-zeichen-langer-zufallswert
POSTGRES_PASSWORD=ein-langer-zufallswert
```

Der Einrichtungs-Code steht dann im Protokoll des Containers `app`.

Weitere mögliche Werte in `.env`: `BACKUP_KEEP` (Anzahl der täglichen Sicherungen, Standard 14), `APP_TIMEZONE`,
`SESSION_DAYS`, `SESSION_MAX_DAYS` (siehe [Konfiguration](#konfiguration)). Nach einer Änderung
`sudo ./docker-setup.sh` erneut starten.

Ohne Docker direkt auf einem Linux-Server: siehe [Installation auf einem Linux-Server](#installation-auf-einem-linux-server).

## Lokal ausprobieren

Voraussetzung ist Node.js ab Version 22. Eine PostgreSQL-Installation ist dafür nicht nötig:
`npm run dev` startet ein projektlokales PostgreSQL aus dem npm-Paket `embedded-postgres`.

```bash
git clone https://github.com/serrikhalil1/urlaubskalender.git
cd urlaubskalender
npm install
npm run seed:demo     # Server starten und Beispieldaten anlegen (nur bei leerer Datenbank)
```

Danach läuft die Anwendung unter <http://localhost:3000>. Die Zugänge der Beispieldaten stehen in der Ausgabe
(Passwort für alle Konten: `urlaub-demo-2026`). Ohne Beispieldaten startet `npm run dev`; dann beginnt die
Anwendung mit der Ersteinrichtung, der Einrichtungs-Code steht in der Ausgabe.

Die Daten des lokalen PostgreSQL liegen unter `~/.local/share/urlaubskalender-dev` (anderer Ort: `DEV_PG_DIR`),
bewusst nicht im Projektordner, weil PostgreSQL nicht auf einem Netzlaufwerk laufen soll. Zum Zurücksetzen den
Ordner löschen. Die Anwendung im Browser immer über die Adresse aus `BASE_URL` aufrufen (Standard:
`http://localhost:3000`, nicht `127.0.0.1`), sonst werden schreibende Anfragen abgelehnt.

Tests: `npm test` (startet dafür ein eigenes PostgreSQL in einem temporären Ordner).

## Installation auf einem Linux-Server

Gedacht für Debian oder Ubuntu mit systemd, geprüft mit Debian 12 in einem Proxmox-Container.

Der [Befehl oben](#mit-einem-befehl-empfohlen) mit der Auswahl „direkt“ erledigt die folgenden Schritte selbst.
Von Hand:

```bash
sudo apt-get install -y git     # auf einem frischen System fehlt Git meist
sudo git clone https://github.com/serrikhalil1/urlaubskalender.git /opt/urlaubskalender
cd /opt/urlaubskalender
sudo ./install.sh
```

Wer als root angemeldet ist, lässt `sudo` weg.

Das Skript fragt nach der Adresse, unter der die Anwendung im Browser aufgerufen wird, und richtet dann ein:

- Git und curl, falls sie fehlen, nach Rückfrage
- Node.js (ab Version 22) und PostgreSQL (ab Version 13), falls sie fehlen, jeweils erst nach Rückfrage.
  Node.js kommt dann aus den Paketen von NodeSource, PostgreSQL aus den Paketquellen des Systems.
- die Datenbank und den Datenbankbenutzer `urlaubskalender` mit zufälligem Passwort
- den Systembenutzer `urlaubskalender`, unter dem der Dienst läuft
- die Abhängigkeiten (`npm ci --omit=dev`)
- die Datei `.env` mit Adresse, Datenbankverbindung und zufälligem `APP_SECRET`
- den systemd-Dienst `urlaubskalender`, der sofort und bei jedem Systemstart startet

Am Ende zeigt es die Adresse und den **Einrichtungs-Code**. Damit wird unter `BASE_URL/setup` der erste
Haupt-Admin angelegt. Danach: Standorte, Abteilungen und Benutzer unter „Einstellungen“ einrichten.

Ohne Rückfragen läuft es mit `sudo ./install.sh --yes --base-url https://urlaub.example.de`. Alle Optionen zeigt
`./install.sh --help`.

Beginnt die Adresse mit `https://`, lauscht der Dienst nur auf `127.0.0.1:3000` und erwartet einen Reverse Proxy
auf demselben Server. Bei `http://` ist er direkt im Netz erreichbar, ohne Verschlüsselung.

Das Protokoll des Dienstes (und damit der Einrichtungs-Code) erscheint mit `journalctl -u urlaubskalender`. Den Code
allein zeigt `sudo ./install.sh --code`.

### Reverse Proxy

Der Proxy stellt HTTPS bereit und reicht Anfragen an `127.0.0.1:3000` weiter. `BASE_URL` muss die öffentliche
https-Adresse sein, dazu gehört `TRUST_PROXY=1` (beides setzt das Skript bei einer https-Adresse selbst).
Beispiel für Caddy:

```
urlaub.example.de {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

Die Komprimierung im Proxy lohnt sich: Die Kalenderdaten einer Firma mit 500 Personen sind unkomprimiert
rund 0,5 MB je Monatsansicht.

Die Anwendung muss unter einer eigenen (Sub-)Domain laufen, nicht in einem Unterpfad.

### Von Hand einrichten

Wer das Skript nicht nutzen möchte oder ein anderes System hat, braucht Node.js ab Version 22 und PostgreSQL ab
Version 13 (die automatischen Tests laufen mit Version 17, die Grundfunktionen sind zusätzlich mit Version 13
geprüft).

1. **Datenbank anlegen** (als PostgreSQL-Administrator):

   ```sql
   CREATE USER urlaubskalender WITH PASSWORD 'ein-eigenes-passwort';
   CREATE DATABASE urlaubskalender OWNER urlaubskalender;
   ```

2. **Programm klonen**, zum Beispiel nach `/opt/urlaubskalender`, und die Abhängigkeiten für den Betrieb
   installieren:

   ```bash
   git clone https://github.com/serrikhalil1/urlaubskalender.git /opt/urlaubskalender
   cd /opt/urlaubskalender
   npm ci --omit=dev
   ```

3. **Konfiguration**: `.env.example` nach `.env` kopieren und `BASE_URL`, `DATABASE_URL` und `APP_SECRET` setzen.
   Die Datei nur für den Dienstbenutzer lesbar machen (`chmod 600 .env`).

4. **Start**: `npm start`. Die Datenbankstruktur wird beim Start angelegt und bei späteren Versionen aktualisiert.
   Beim ersten Start steht im Protokoll der Einrichtungs-Code.

5. **Als Dienst betreiben** (systemd), Beispiel für `/etc/systemd/system/urlaubskalender.service`:

   ```ini
   [Unit]
   Description=Urlaubskalender
   After=network.target postgresql.service

   [Service]
   User=urlaubskalender
   WorkingDirectory=/opt/urlaubskalender
   Environment=NODE_ENV=production
   ExecStart=/usr/bin/node server/index.js
   Restart=on-failure
   NoNewPrivileges=true
   PrivateTmp=true

   [Install]
   WantedBy=multi-user.target
   ```

### Aktualisieren

Am einfachsten mit dem [Befehl aus Schritt 2](#in-4-schritten). Er wechselt auf die neueste veröffentlichte Version.
Von Hand:

```bash
cd /opt/urlaubskalender
sudo git fetch --tags
sudo git checkout v1.1.0      # gewünschte Version, siehe CHANGELOG.md
sudo ./install.sh
```

Das Skript sichert zuerst die Datenbank (und bricht ab, wenn das nicht gelingt), lässt die Datei `.env` und die
Datenbank sonst unverändert, installiert die Abhängigkeiten neu und startet den Dienst neu.

### Datensicherung

`install.sh` richtet eine tägliche Sicherung ein (systemd-Timer `urlaubskalender-backup.timer`). Sie liegt in
`/var/backups/urlaubskalender`, die letzten 14 bleiben erhalten; vor jedem Update kommt eine weitere hinzu
(`vor-update-…`). Einspielen:

```bash
sudo systemctl stop urlaubskalender
sudo runuser -u postgres -- pg_restore -d urlaubskalender --clean --if-exists /var/backups/urlaubskalender/DATEI.dump
sudo systemctl start urlaubskalender
```

Zusätzlich die Datei `.env` sichern: Ohne denselben `APP_SECRET` lassen sich das gespeicherte SMTP-Passwort und das
Client-Secret nicht mehr entschlüsseln (sie müssten dann neu eingetragen werden). Die Sicherungen liegen auf demselben
Rechner; für den Fall eines Defekts gehört eine Kopie an einen anderen Ort.

## Konfiguration

| Variable | Bedeutung | Standard |
|---|---|---|
| `BASE_URL` | Öffentliche Adresse der Anwendung | `http://localhost:PORT` |
| `DATABASE_URL` | Verbindung zu PostgreSQL | – (Pflicht im Betrieb) |
| `APP_SECRET` | Schlüssel für gespeicherte Zugangsdaten, mindestens 32 Zeichen | – (Pflicht im Betrieb) |
| `HOST`, `PORT` | Adresse und Port des Dienstes | `127.0.0.1`, `3000` |
| `TRUST_PROXY` | Anzahl vorgeschalteter Reverse Proxys | aus |
| `APP_TIMEZONE` | Zeitzone für „heute“ | `Europe/Berlin` |
| `SESSION_DAYS` | Gültigkeit einer Anmeldung ohne Aktivität | `14` |
| `SESSION_MAX_DAYS` | Spätestens dann ist eine neue Anmeldung nötig | `30` |
| `MIGRATE_ON_START` | Datenbankstruktur beim Start aktualisieren | `true` |

Alles Weitere (Erscheinungsbild, Standorte, Abteilungen, Benutzer, Single Sign-on, E-Mail) stellt der
Haupt-Admin in der Anwendung unter „Einstellungen“ ein.

### Single Sign-on (OpenID Connect)

Unter „Einstellungen → Anmeldung“ Adresse des Anmeldedienstes (Issuer-URL), Client-ID und Client-Secret eintragen.
Beim Anmeldedienst (Keycloak, authentik, Pocket ID, Microsoft Entra ID …) eine Anwendung mit der dort angezeigten
**Redirect-URI** anlegen; benötigt werden die Bereiche `openid profile email`. „Verbindung prüfen“ zeigt, ob der
Dienst erreichbar ist. Ist die Anwendung zusätzlich unter einer zweiten Adresse erreichbar (zum Beispiel lokal und
von außen), diese als „Externe Adresse“ eintragen und bei „Redirect-URI“ auswählen, über welche Adresse die Anmeldung
läuft. Benutzer werden über die E-Mail-Adresse zugeordnet. Ein bestehendes Konto wird nur verknüpft, wenn der
Anmeldedienst die Adresse ausdrücklich bestätigt; bestätigt er sie grundsätzlich nicht (zum Beispiel Microsoft Entra
ID), den Schalter „E-Mail-Adressen des Anmeldedienstes gelten als bestätigt“ einschalten. Unbekannte Benutzer werden
beim ersten Anmelden nur angelegt, wenn der entsprechende Schalter an ist (ab Werk aus). Die Adresse des Anmeldedienstes muss mit `https://`
beginnen.

### Sicherung und Wiederherstellung

Unter „Einstellungen → Sicherung“ lädt der Haupt-Admin eine verschlüsselte Datei (`.ukb`) mit dem gesamten
Datenbestand herunter: alle Tabellen Zeile für Zeile, die Zählerstände, das Logo und die gespeicherten Zugangsdaten.
Verschlüsselt wird mit einem frei gewählten Kennwort (scrypt, AES-256-GCM); ohne das Kennwort ist die Datei wertlos.

Die Wiederherstellung ersetzt den gesamten Bestand in einem Schritt. Der eingespielte Stand wird gegen die Prüfsummen
der Sicherung kontrolliert; schlägt etwas fehl, bleibt die Datenbank unverändert. Eine Sicherung lässt sich auch auf
einer anderen Installation einspielen (anderer `APP_SECRET`, neuere Fassung der Anwendung). Nicht enthalten ist die
Datei `.env`; `BASE_URL`, `DATABASE_URL` und `APP_SECRET` gehören zur jeweiligen Installation.

### E-Mail

Unter „Einstellungen → E-Mail“ den SMTP-Zugang eines Postfachs eintragen und mit der Test-E-Mail prüfen.
Verschickt werden Benachrichtigungen an Teamleiter und Betroffene, Einladungslinks und „Passwort vergessen“.
Nicht zustellbare Nachrichten werden mehrfach erneut versucht.

### Kalender-Abo

Jeder Benutzer hat im Profil einen persönlichen Abo-Link (iCalendar). Outlook, Google- und Apple-Kalender rufen
ihn regelmäßig ab; dafür muss der Server für das jeweilige Kalenderprogramm erreichbar sein.

## Regeln

- **Abwesenheitsarten**: Urlaub, Homeoffice, Dienstreise, Abwesend, Sonderurlaub, Überstundenausgleich.
  „Abwesend“ ist die neutrale Art für alles Ungeplante (zum Beispiel Krankheit): Sie nennt keinen Grund, zählt nicht
  aufs Kontingent und sieht für Kollegen aus wie jeder private Eintrag. Die Anwendung speichert keinen Grund „krank“.
  Gibt der Haupt-Admin private Angaben unter „Einstellungen → Benutzer“ frei (ab Werk aus), kann jeder an eigenen
  Einträgen eine kurze Notiz hinterlegen und „Abwesend“ für sich als krank markieren. Beides sieht niemand sonst, auch
  nicht Teamleitung oder Haupt-Admin; es wirkt auf keine Regel und steht in keinem Protokoll. Gespeichert wird es in
  der Datenbank und damit auch in Sicherungen.
  Nur Urlaub zählt aufs Kontingent.
- **Zählung**: Montag bis Freitag. Wochenenden und die gesetzlichen Feiertage am Standort (Bundesland) der Person
  werden angezeigt, aber nie abgezogen. Halbe Tage zählen 0,5. Der 24.12. und 31.12. sind normale Arbeitstage.
- **Kontingent**: Jahresanspruch plus Korrektur je Benutzer und Jahr. Hat der Haupt-Admin es unter „Einstellungen →
  Benutzer“ freigegeben, trägt jeder seinen Jahresanspruch unter „Mein Urlaub“ selbst ein (zum Beispiel bei Teilzeit);
  ab Werk ist das aus. Die Korrektur pflegen Teamleitung und Haupt-Admin. Fehlt ein Jahr, gilt der Anspruch des letzten
  vorhandenen Jahres, sonst der Standardwert. Ohne eingeschalteten Übertrag beginnt jedes Jahr mit dem vollen Anspruch.
  Das Kontingent lässt sich nicht überziehen, auch nicht durch Teamleitung oder Haupt-Admin; reicht es nicht, muss
  zuerst der Anspruch oder die Korrektur angepasst werden.
- **Genehmigung** (ab Werk aus, „Einstellungen → Regeln“): Eingeschaltet gilt Urlaub, den Mitarbeiter für sich
  eintragen, erst nach der Genehmigung durch die Teamleitung ihrer Abteilung oder den Haupt-Admin. Bis dahin ist er als
  beantragt markiert und belegt das Kontingent bereits. Alle anderen Arten und Einträge durch Teamleitung oder
  Haupt-Admin gelten sofort. Wer an einem genehmigten Urlaub Art oder Zeitraum ändert, beantragt neu. Ein abgelehnter
  Antrag gibt die Tage frei, verschwindet aus dem Kalender und bleibt für die Person mit Begründung unter „Mein Urlaub“
  stehen. Wird die Genehmigung abgeschaltet, gelten offene Anträge als eingetragen.
- **Übertrag** (ab Werk aus, „Einstellungen → Regeln“): Eingeschaltet geht nicht genommener Urlaub ins Folgejahr über,
  auf Wunsch nur bis zu einer Obergrenze. Der Übertrag wird zuerst verbraucht. Mit Verfallstag (ab Werk der 31.3.) deckt
  er nur Urlaubstage bis zu diesem Tag, der Rest verfällt und wird nicht weiter übertragen; ohne Verfallstag trägt er
  sich Jahr für Jahr fort. Übertragen wird erstmals der Resturlaub des eingestellten Jahres (ab Werk das Jahr des
  Einschaltens) und frühestens der des Jahres, in dem das Benutzerkonto angelegt wurde.
- **Betriebsferien** zählen für alle Betroffenen als Urlaubstage (firmenweit durch den Haupt-Admin, je Abteilung
  auch durch die Teamleitung). Nicht angerechnet werden als „Abwesend“ eingetragene Tage sowie Tage vor dem Anlegen des
  Benutzerkontos.
- **Urlaubssperre**: Im gesperrten Zeitraum können Mitarbeiter keinen Urlaub eintragen; Teamleitung und
  Haupt-Admin dürfen es trotzdem. Andere Arten sind nicht betroffen.
- **Mindestbesetzung**: nur eine Warnung beim Eintragen und eine Markierung im Kalender der Teamleitung.
  Homeoffice und Dienstreise zählen als anwesend.
- **Sichtbarkeit**: Jeder legt im Profil und je Eintrag fest, ob die eigene Abteilung und ob die übrige Firma ihn
  öffentlich (die Art ist sichtbar) oder privat (nur „abwesend“) sieht. Teamleitung der Abteilung und Haupt-Admin
  sehen immer alles.
- **Gruppen**: Der Haupt-Admin kann Abteilungen unter „Einstellungen → Abteilungen“ zu Gruppen zusammenfassen (zum
  Beispiel je Stockwerk). Eine Gruppe ist ein Sichtkreis: Ihre Abteilungen sehen im Kalender nur einander, und zwar
  so, wie sonst nur die eigene Abteilung. Abteilungen ohne Gruppe sehen alle anderen Abteilungen ohne Gruppe; ohne
  Gruppen sieht also jeder jeden. Haupt-Admin und Teamleitung (für ihre Abteilungen) sind nicht eingeschränkt,
  Verwaltungsrechte entstehen durch Gruppen nicht.
  Kontingente sehen nur die Person selbst, ihre Teamleitung und der Haupt-Admin.
- **Protokoll**: Jede Änderung wird festgehalten. Die Teamleitung sieht das Protokoll ihrer Abteilung, der
  Haupt-Admin alles.

## Aufbau

| Ordner | Inhalt |
|---|---|
| `server/` | Server: `rules.js` (Fachregeln), `holidays.js` (Feiertage), `routes/` (Schnittstellen), `migrations/` (Datenbankstruktur) |
| `public/` | Oberfläche: `js/views/` (Ansichten), `js/locales/` (Texte Deutsch/Englisch), `css/app.css`, `fonts/` (Schrift Inter, SIL Open Font License) |
| `scripts/` | `dev.js` (lokaler Start), `seed-demo.js` (Beispieldaten) |
| `install.sh` | Einrichtung auf einem Server (siehe oben) |
| `test/` | Automatische Tests |

## Versionen und Sicherheit

Was sich in welcher Version geändert hat, steht in [CHANGELOG.md](CHANGELOG.md). Sicherheitslücken bitte vertraulich
melden, wie in [SECURITY.md](SECURITY.md) beschrieben. Wie eine neue Version entsteht, steht in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Lizenz

GNU Affero General Public License v3.0, siehe [LICENSE](LICENSE). Nutzen und Verändern ist privat und gewerblich
erlaubt. Wer eine veränderte Fassung weitergibt oder als Web-Dienst anbietet, muss deren Quellcode ebenfalls unter
dieser Lizenz zugänglich machen.
