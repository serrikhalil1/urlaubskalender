#!/usr/bin/env bash
# Urlaubskalender – Einrichtung auf einem Linux-Server mit systemd (Debian, Ubuntu).
#
# Aufruf im geklonten Ordner:
#   sudo ./install.sh
#
# Das Skript richtet ein: Node.js und PostgreSQL (nur nach Rückfrage, falls sie fehlen), Datenbank und
# Datenbankbenutzer, einen Systembenutzer, die Abhängigkeiten, die Datei .env und den systemd-Dienst.
# Es kann beliebig oft laufen, auch nach "git pull": Die vorhandene .env und die Datenbank bleiben erhalten.
set -Eeuo pipefail
umask 022
trap 'printf "\nAbgebrochen in Zeile %s. Die Meldung darüber nennt den Grund.\n" "$LINENO" >&2' ERR

APP_NAME=urlaubskalender # so heißen Dienst, Systembenutzer, Datenbank und Datenbankbenutzer
NODE_MIN=22              # mindestens nötige Hauptversion von Node.js
NODE_INSTALL=24          # diese Versionslinie wird installiert, wenn Node.js fehlt oder zu alt ist
PG_MIN=13                # mindestens nötige Hauptversion von PostgreSQL

APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ENV_FILE=$APP_DIR/.env
UNIT_FILE=/etc/systemd/system/$APP_NAME.service
BACKUP_DIR=/var/backups/$APP_NAME
BACKUP_UNIT=/etc/systemd/system/$APP_NAME-backup.service
BACKUP_TIMER=/etc/systemd/system/$APP_NAME-backup.timer
BACKUP_KEEP=14 # so viele tägliche Sicherungen bleiben erhalten

BASE_URL=
PORT=3000
LISTEN=
ASSUME_YES=0
DB_URL=
ACTION=install

usage() {
	cat <<EOF
Aufruf: sudo ./install.sh [Optionen]

  --base-url ADRESSE   Adresse, unter der die Anwendung im Browser aufgerufen wird,
                       zum Beispiel https://urlaub.example.de oder http://192.168.0.20:3000
  --port NUMMER        Port des Dienstes (Standard: 3000)
  --listen ADRESSE     Adresse, auf der der Dienst lauscht (Standard: 127.0.0.1 bei https,
                       sonst 0.0.0.0)
  --code               Einrichtungs-Code erneut anzeigen
  --yes                keine Rückfragen: fehlende Programme installieren, Standardwerte nehmen
  -h, --help           diese Hilfe

Adresse, Port und Lauschadresse gelten nur bei der ersten Einrichtung. Danach stehen sie in der
Datei .env und werden dort geändert.
EOF
}

say() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
	printf '\nFehler: %s\n' "$*" >&2
	exit 1
}

# Rückfrage: "j" oder "y" bestätigt, "n" oder Enter lehnt ab, alles andere wird erneut gefragt.
confirm() {
	[[ $ASSUME_YES -eq 1 ]] && return 0
	[[ -t 0 ]] || die "$1 Ohne Eingabemöglichkeit bitte mit --yes aufrufen."
	local answer
	while true; do
		read -r -p "    $1 [j/N] " answer
		case $answer in
		[jJyY]*) return 0 ;;
		"" | [nN]*) return 1 ;;
		*) info "Bitte j (ja) oder n (nein) eingeben." ;;
		esac
	done
}

parse_args() {
	while [[ $# -gt 0 ]]; do
		case $1 in
		--base-url)
			[[ $# -ge 2 ]] || die "Nach --base-url fehlt die Adresse."
			BASE_URL=$2
			shift 2
			;;
		--port)
			[[ $# -ge 2 ]] || die "Nach --port fehlt die Nummer."
			PORT=$2
			shift 2
			;;
		--listen)
			[[ $# -ge 2 ]] || die "Nach --listen fehlt die Adresse."
			LISTEN=$2
			shift 2
			;;
		--code)
			ACTION=code
			shift
			;;
		--yes)
			ASSUME_YES=1
			shift
			;;
		-h | --help)
			usage
			exit 0
			;;
		*) die "Unbekannte Option: $1 (Hilfe: ./install.sh --help)" ;;
		esac
	done
	if ! [[ $PORT =~ ^[0-9]+$ ]] || ((10#$PORT < 1 || 10#$PORT > 65535)); then
		die "Der Port muss eine Zahl zwischen 1 und 65535 sein."
	fi
	PORT=$((10#$PORT))
}

check_system() {
	[[ $EUID -eq 0 ]] || die "Bitte mit Administratorrechten starten: sudo ./install.sh"
	if ! [[ -d /run/systemd/system ]] || ! command -v systemctl >/dev/null; then
		die "Dieses Skript braucht ein System mit systemd."
	fi
	command -v runuser >/dev/null || die "Das Programm runuser fehlt (Paket util-linux)."
	[[ -f $APP_DIR/package.json && -f $APP_DIR/server/index.js ]] || die "install.sh muss im Ordner des Urlaubskalenders liegen."
	[[ $APP_DIR =~ ^[A-Za-z0-9_./-]+$ ]] || die "Der Ordner $APP_DIR enthält Leer- oder Sonderzeichen. Bitte an einen einfachen Ort klonen, zum Beispiel nach /opt/$APP_NAME."
	if [[ $APP_DIR == /tmp/* || $APP_DIR == /var/tmp/* ]]; then
		die "Der Ordner $APP_DIR liegt in einem temporären Verzeichnis, dort findet der Dienst ihn nicht. Bitte an einen festen Ort klonen, zum Beispiel nach /opt/$APP_NAME."
	fi
}

node_major() {
	node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

random_token() { # random_token BYTES KODIERUNG
	node -e 'process.stdout.write(require("node:crypto").randomBytes(Number(process.argv[1])).toString(process.argv[2]))' "$1" "$2"
}

# ---------- Grundprogramme ----------
# git braucht es für Aktualisierungen (git pull), curl für die Installation von Node.js.
ensure_tools() {
	local missing=() tool
	for tool in git curl; do
		command -v "$tool" >/dev/null || missing+=("$tool")
	done
	((${#missing[@]} > 0)) || return 0
	say "Grundprogramme"
	info "Es fehlt: ${missing[*]}"
	command -v apt-get >/dev/null || die "Bitte ${missing[*]} installieren und das Skript erneut starten."
	confirm "Jetzt aus den Paketquellen des Systems installieren?" || die "Ohne ${missing[*]} geht es nicht weiter."
	export DEBIAN_FRONTEND=noninteractive
	apt-get update
	apt-get install -y "${missing[@]}" ca-certificates
}

# ---------- Node.js ----------
ensure_node() {
	say "Node.js"
	local major
	major=$(node_major)
	if ((major < NODE_MIN)); then
		if ((major > 0)); then
			info "Gefunden: Node.js $(node --version). Nötig ist Version $NODE_MIN oder neuer."
		else
			info "Node.js ist nicht installiert. Nötig ist Version $NODE_MIN oder neuer."
		fi
		command -v apt-get >/dev/null || die "Bitte Node.js $NODE_MIN oder neuer installieren und das Skript erneut starten."
		confirm "Node.js $NODE_INSTALL jetzt aus den Paketen von NodeSource (deb.nodesource.com) installieren?" || die "Ohne Node.js ab Version $NODE_MIN geht es nicht weiter."
		export DEBIAN_FRONTEND=noninteractive
		apt-get update
		apt-get install -y curl ca-certificates
		local setup
		setup=$(mktemp)
		curl -fsSL "https://deb.nodesource.com/setup_${NODE_INSTALL}.x" -o "$setup"
		bash "$setup"
		rm -f "$setup"
		apt-get install -y nodejs
		hash -r
		(($(node_major) >= NODE_MIN)) || die "Node.js $NODE_INSTALL ließ sich nicht installieren."
	fi
	command -v npm >/dev/null || die "npm fehlt. Bitte installieren (zum Beispiel: apt-get install npm) und das Skript erneut starten."
	info "Node.js $(node --version) ist vorhanden."
}

# ---------- PostgreSQL ----------
# Führt SQL als Datenbankverwalter aus. Das SQL kommt über die Standardeingabe, damit Passwörter
# nicht in der Prozessliste erscheinen.
pg() {
	(cd / && runuser -u postgres -- psql -X -q -A -t -v ON_ERROR_STOP=1 "$@")
}

ensure_postgres() {
	say "PostgreSQL"
	if ! command -v psql >/dev/null || ! id postgres >/dev/null 2>&1; then
		info "PostgreSQL ist nicht installiert. Nötig ist Version $PG_MIN oder neuer."
		command -v apt-get >/dev/null || die "Bitte PostgreSQL $PG_MIN oder neuer installieren und das Skript erneut starten."
		confirm "PostgreSQL jetzt aus den Paketquellen des Systems installieren?" || die "Ohne PostgreSQL geht es nicht weiter."
		export DEBIAN_FRONTEND=noninteractive
		apt-get update
		apt-get install -y postgresql
	fi
	systemctl start postgresql >/dev/null 2>&1 || true
	local tries=0
	until pg -c 'select 1' >/dev/null 2>&1; do
		tries=$((tries + 1))
		((tries <= 20)) || die "PostgreSQL antwortet nicht. Läuft der Dienst? (systemctl status postgresql)"
		sleep 1
	done
	local version_num
	version_num=$(pg -c 'show server_version_num')
	((version_num >= PG_MIN * 10000)) || die "PostgreSQL $(pg -c 'show server_version') ist zu alt. Nötig ist Version $PG_MIN oder neuer."
	info "PostgreSQL $(pg -c 'show server_version') ist vorhanden."
}

# Legt Datenbankbenutzer und Datenbank an und setzt DB_URL. Eine vorhandene Datenbank bleibt unverändert.
setup_database() {
	say "Datenbank"
	local password port
	password=$(random_token 24 hex)
	port=$(pg -c 'show port')
	if [[ $(pg -c "select 1 from pg_roles where rolname = '$APP_NAME'") == 1 ]]; then
		pg <<SQL
alter role "$APP_NAME" with login password '$password';
SQL
		info "Der Datenbankbenutzer $APP_NAME war vorhanden und hat ein neues Passwort bekommen."
	else
		pg <<SQL
create role "$APP_NAME" with login password '$password';
SQL
		info "Datenbankbenutzer $APP_NAME angelegt."
	fi
	if [[ $(pg -c "select 1 from pg_database where datname = '$APP_NAME'") == 1 ]]; then
		info "Die Datenbank $APP_NAME ist vorhanden und bleibt unverändert."
	else
		pg -c "create database \"$APP_NAME\" owner \"$APP_NAME\""
		info "Datenbank $APP_NAME angelegt."
	fi
	# Nur der eigene Datenbankbenutzer darf sich mit dieser Datenbank verbinden (nicht jede Rolle des Servers).
	pg <<SQL
revoke connect on database "$APP_NAME" from public;
grant connect on database "$APP_NAME" to "$APP_NAME";
SQL
	DB_URL="postgres://$APP_NAME:$password@127.0.0.1:$port/$APP_NAME"
}

# ---------- Systembenutzer ----------
ensure_user() {
	say "Systembenutzer"
	if id "$APP_NAME" >/dev/null 2>&1; then
		info "Der Benutzer $APP_NAME ist vorhanden."
	else
		useradd --system --user-group --home-dir "$APP_DIR" --no-create-home --shell /usr/sbin/nologin "$APP_NAME"
		info "Benutzer $APP_NAME angelegt."
	fi
	runuser -u "$APP_NAME" -- test -r "$APP_DIR/package.json" ||
		die "Der Benutzer $APP_NAME kann den Ordner $APP_DIR nicht lesen. Bitte an einen allgemein lesbaren Ort klonen, zum Beispiel nach /opt/$APP_NAME."
	# Der Dienst darf sein eigenes Programm nicht verändern können: Schreibrechte für Gruppe und andere entfernen.
	chmod -R go-w "$APP_DIR"
	if runuser -u "$APP_NAME" -- test -w "$APP_DIR/server" || runuser -u "$APP_NAME" -- test -w "$APP_DIR/package.json"; then
		die "Der Benutzer $APP_NAME hat Schreibrechte im Ordner $APP_DIR. Der Ordner muss einem anderen Benutzer gehören (üblich: root), zum Beispiel: chown -R root:root $APP_DIR"
	fi
	runuser -u "$APP_NAME" -- "$(command -v node)" --version >/dev/null 2>&1 ||
		die "Der Benutzer $APP_NAME kann Node.js unter $(command -v node) nicht ausführen. Bitte Node.js für alle Benutzer installieren."
}

# ---------- Abhängigkeiten ----------
install_dependencies() {
	say "Abhängigkeiten"
	(cd "$APP_DIR" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --no-update-notifier)
}

# ---------- Konfiguration ----------
# Schreibt die Datei .env. Erwartet BASE_URL, PORT, LISTEN und DB_URL.
write_env() {
	local secret
	secret=$(random_token 48 base64url)
	: >"$ENV_FILE"
	chmod 640 "$ENV_FILE"
	{
		echo "# Erzeugt von install.sh am $(date +%F). Was die Einstellungen bedeuten, steht in .env.example."
		echo "BASE_URL=$BASE_URL"
		echo "DATABASE_URL=$DB_URL"
		echo "APP_SECRET=$secret"
		echo "HOST=$LISTEN"
		echo "PORT=$PORT"
		if [[ $BASE_URL == https://* ]]; then echo "TRUST_PROXY=1"; fi
	} >>"$ENV_FILE"
}

# Fragt die Adresse der Anwendung ab und prüft sie, bevor etwas eingerichtet wird.
ask_address() {
	local address default_url
	address=$(hostname -I 2>/dev/null | awk '{print $1}')
	default_url="http://${address:-localhost}:$PORT"
	if [[ -z $BASE_URL ]]; then
		if [[ $ASSUME_YES -eq 1 || ! -t 0 ]]; then
			BASE_URL=$default_url
		else
			say "Adresse"
			info "Unter dieser Adresse wird der Urlaubskalender später im Browser geöffnet."
			info ""
			info "Im Normalfall einfach Enter drücken, der Vorschlag in Klammern passt."
			info "Nur ändern, wenn ein eigener Name (zum Beispiel http://urlaub.fritz.box:3000)"
			info "oder eine Internet-Adresse mit https genutzt werden soll."
			info ""
			read -r -p "    Adresse [$default_url]: " BASE_URL
			BASE_URL=${BASE_URL:-$default_url}
		fi
	fi
	BASE_URL=${BASE_URL%/}
	[[ $BASE_URL =~ ^https?://[^/[:space:]]+$ ]] ||
		die "Die Adresse muss mit http:// oder https:// beginnen und darf keinen Pfad enthalten (Beispiel: https://urlaub.example.de)."
	if [[ -z $LISTEN ]]; then
		if [[ $BASE_URL == https://* ]]; then LISTEN=127.0.0.1; else LISTEN=0.0.0.0; fi
	fi
}

configure() {
	say "Konfiguration"
	write_env
	chown "root:$APP_NAME" "$ENV_FILE"
	info "Die Datei .env ist angelegt (Adresse: $BASE_URL)."
	if [[ $BASE_URL == https://* ]]; then
		info "Der Dienst lauscht auf $LISTEN:$PORT. Die Adresse beginnt mit https, deshalb muss ein"
		info "Reverse Proxy auf diesem Server die Anfragen dorthin weiterreichen (siehe README)."
	else
		info "Der Dienst lauscht auf $LISTEN:$PORT und ist ohne Verschlüsselung erreichbar."
		info "Für den Betrieb über das Internet gehört ein Reverse Proxy mit HTTPS davor (siehe README)."
	fi
}

# ---------- Datensicherung ----------
# Ob die Datenbank des Urlaubskalenders auf diesem Rechner liegt (nur dann kann das Skript sie sichern).
local_database() {
	id postgres >/dev/null 2>&1 && command -v psql >/dev/null &&
		[[ $(pg -c "select 1 from pg_database where datname = '$APP_NAME'" 2>/dev/null) == 1 ]]
}

# Sichert die Datenbank, bevor eine neue Version sie verändern kann.
backup_before_update() {
	say "Datenbank sichern"
	if ! local_database; then
		info "Die Datenbank liegt nicht auf diesem Rechner, die Sicherung wird übersprungen."
		return
	fi
	install -d -o postgres -g postgres -m 700 "$BACKUP_DIR"
	local file
	file=$BACKUP_DIR/vor-update-$(date +%Y-%m-%d-%H%M%S).dump
	if ! (cd / && runuser -u postgres -- pg_dump -Fc -f "$file" "$APP_NAME"); then
		rm -f "$file"
		die "Die Sicherung vor dem Update ist fehlgeschlagen. Das Update wurde nicht durchgeführt."
	fi
	info "Gesichert in $file"
	# Nur die letzten fünf Sicherungen vor Updates aufbewahren (die Namen enthalten Datum und Uhrzeit)
	find "$BACKUP_DIR" -maxdepth 1 -name 'vor-update-*.dump' | sort -r | tail -n +6 | xargs -r rm -f --
}

# Richtet die tägliche Sicherung der Datenbank nach $BACKUP_DIR ein (systemd-Timer).
setup_backup() {
	say "Tägliche Sicherung"
	if ! local_database; then
		info "Die Datenbank liegt nicht auf diesem Rechner. Bitte die Sicherung dort einrichten."
		return
	fi
	install -d -o postgres -g postgres -m 700 "$BACKUP_DIR"
	cat >"$BACKUP_UNIT" <<EOF
[Unit]
Description=Urlaubskalender: Sicherung der Datenbank
After=postgresql.service

[Service]
Type=oneshot
User=postgres
Group=postgres
UMask=0077
ExecStart=/bin/sh -c 'f=$BACKUP_DIR/$APP_NAME-\$\$(date +%%Y-%%m-%%d-%%H%%M).dump; pg_dump -Fc -f "\$\$f.tmp" $APP_NAME && mv "\$\$f.tmp" "\$\$f" || { rm -f "\$\$f.tmp"; exit 1; }; ls -1t $BACKUP_DIR/$APP_NAME-*.dump | tail -n +$((BACKUP_KEEP + 1)) | xargs -r rm -f'
EOF
	cat >"$BACKUP_TIMER" <<EOF
[Unit]
Description=Urlaubskalender: tägliche Sicherung der Datenbank

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
	systemctl daemon-reload
	systemctl enable --now "$APP_NAME-backup.timer" >/dev/null 2>&1
	info "Jeden Tag wird die Datenbank nach $BACKUP_DIR gesichert (die letzten $BACKUP_KEEP Sicherungen bleiben)."
}

# ---------- Dienst ----------
# Gibt die Dienstbeschreibung für systemd aus.
render_unit() {
	cat <<EOF
[Unit]
Description=Urlaubskalender
After=network.target postgresql.service

[Service]
User=$APP_NAME
Group=$APP_NAME
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
ExecStart=$(command -v node) server/index.js
Restart=on-failure
# Abschottung: Der Dienst braucht nur Lesezugriff auf seinen Ordner und das Netzwerk.
# (Bewusst nur Optionen, die auch in einem unprivilegierten LXC-Container funktionieren.)
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectClock=true
ProtectHostname=true
ProtectKernelLogs=true
ProtectKernelModules=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=true
RestrictRealtime=true
RestrictSUIDSGID=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources
RemoveIPC=true
KeyringMode=private
UMask=0077
MemoryMax=1G

[Install]
WantedBy=multi-user.target
EOF
}

# Liest eine Einstellung aus der Datei .env.
env_value() {
	sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

# Prüft, ob die Anwendung auf dem angegebenen Port antwortet.
responds() {
	node -e 'fetch(process.argv[1]).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "$1" 2>/dev/null
}

start_service() {
	say "Dienst"
	render_unit >"$UNIT_FILE"
	systemctl daemon-reload
	systemctl enable "$APP_NAME" >/dev/null 2>&1
	local since host port url tries=0
	since=$(date '+%Y-%m-%d %H:%M:%S')
	systemctl restart "$APP_NAME"
	host=$(env_value HOST)
	port=$(env_value PORT)
	if [[ -z $host || $host == 0.0.0.0 ]]; then host=127.0.0.1; fi
	url="http://$host:${port:-3000}/"
	until responds "$url"; do
		tries=$((tries + 1))
		if ((tries > 30)) || systemctl is-failed --quiet "$APP_NAME"; then
			journalctl -u "$APP_NAME" --since "$since" --no-pager -n 30 >&2 || true
			die "Der Dienst antwortet nicht. Die letzten Meldungen stehen darüber."
		fi
		sleep 1
	done
	info "Der Dienst $APP_NAME läuft und startet künftig automatisch."

	local base code
	base=$(env_value BASE_URL)
	code=$(journalctl -u "$APP_NAME" --since "$since" --no-pager -o cat 2>/dev/null | sed -n 's/^ *Einrichtungs-Code: *//p' | tail -n 1)
	say "Fertig"
	info "Der Urlaubskalender ist erreichbar unter: $base"
	if [[ -n $code ]]; then
		info "Ersteinrichtung: $base/setup"
		info "Einrichtungs-Code: $code"
	fi
	info "Meldungen des Dienstes: journalctl -u $APP_NAME -f"
}

# Zeigt den Einrichtungs-Code des laufenden Dienstes erneut an. Der Code entsteht bei jedem Start neu, solange
# es noch keinen Benutzer gibt, und steht nur im Protokoll dieses Starts.
show_code() {
	[[ -f $ENV_FILE ]] || die "Noch nicht eingerichtet. Bitte zuerst sudo ./install.sh starten."
	systemctl is-active --quiet "$APP_NAME" || die "Der Dienst $APP_NAME läuft nicht. Starten mit: systemctl start $APP_NAME"
	local host port base invocation code status=0
	host=$(env_value HOST)
	port=$(env_value PORT)
	if [[ -z $host || $host == 0.0.0.0 ]]; then host=127.0.0.1; fi
	base=$(env_value BASE_URL)
	say "Einrichtungs-Code"
	node -e '
		fetch(process.argv[1])
			.then(r => r.ok ? r.json() : Promise.reject())
			.then(j => process.exit(j.setupRequired ? 0 : 2), () => process.exit(1));
	' "http://$host:${port:-3000}/api/public" 2>/dev/null || status=$?
	if ((status == 2)); then
		info "Die Ersteinrichtung ist abgeschlossen, ein Einrichtungs-Code wird nicht mehr gebraucht."
		return
	fi
	((status == 0)) || die "Der Dienst antwortet nicht. Meldungen: journalctl -u $APP_NAME -n 30"
	invocation=$(systemctl show -p InvocationID --value "$APP_NAME")
	code=$(journalctl "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat 2>/dev/null | sed -n 's/^ *Einrichtungs-Code: *//p' | tail -n 1)
	if [[ -n $code ]]; then
		info "Ersteinrichtung: $base/setup"
		info "Einrichtungs-Code: $code"
	else
		info "Der Code steht nicht mehr im Protokoll. Ein Neustart erzeugt einen neuen:"
		info "  systemctl restart $APP_NAME   und danach   sudo ./install.sh --code"
	fi
}

main() {
	parse_args "$@"
	check_system
	if [[ $ACTION == code ]]; then
		show_code
		return
	fi
	ensure_tools
	ensure_node
	if [[ -f $ENV_FILE ]]; then
		backup_before_update
		ensure_user
		install_dependencies
		say "Konfiguration"
		info "Die vorhandene Datei .env bleibt unverändert, ebenso die Datenbank."
	else
		ask_address
		ensure_postgres
		ensure_user
		install_dependencies
		setup_database
		configure
	fi
	setup_backup
	start_service
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
	main "$@"
fi
