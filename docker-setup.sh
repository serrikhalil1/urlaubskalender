#!/usr/bin/env bash
# Urlaubskalender – Einrichtung mit Docker.
#
# Aufruf im Ordner mit docker-compose.yml:
#   ./docker-setup.sh            erste Einrichtung oder erneuter Start
#   ./docker-setup.sh --update   Datenbank sichern, neueste Version holen und neu starten
#   ./docker-setup.sh --code     Einrichtungs-Code erneut anzeigen
#
# Beim ersten Aufruf legt das Skript die Datei .env mit Adresse und zufälligen Passwörtern an. Eine vorhandene
# .env bleibt unverändert, ebenso die Daten in der Datenbank. Sicherungen liegen im Ordner backups daneben.
set -Eeuo pipefail
umask 077
trap 'printf "\nAbgebrochen in Zeile %s. Die Meldung darüber nennt den Grund.\n" "$LINENO" >&2' ERR

APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ENV_FILE=$APP_DIR/.env
BACKUP_DIR=$APP_DIR/backups
# Hier liegen die Dateien der neuesten veröffentlichten Version.
DOWNLOAD=${URLAUB_DOWNLOAD:-https://github.com/serrikhalil1/urlaubskalender/releases/latest/download}

BASE_URL=
PORT=3000
ASSUME_YES=0
OWN_PROXY=0
ACTION=install

usage() {
	cat <<EOF
Aufruf: ./docker-setup.sh [Optionen]

  --base-url ADRESSE   Adresse, unter der die Anwendung im Browser aufgerufen wird,
                       zum Beispiel http://192.168.0.20:3000 oder https://urlaub.example.de
  --port NUMMER        Port auf diesem Rechner (Standard: 3000)
  --own-proxy          bei einer https-Adresse keinen eigenen HTTPS-Dienst (Caddy) starten,
                       weil schon ein Reverse Proxy davor steht
  --update             Datenbank sichern, neueste Version holen und neu starten
  --code               Einrichtungs-Code erneut anzeigen
  --yes                keine Rückfragen, Standardwerte nehmen
  -h, --help           diese Hilfe

Adresse und Port gelten nur bei der ersten Einrichtung. Danach stehen sie in der Datei .env
und werden dort geändert (danach ./docker-setup.sh erneut starten).
EOF
}

say() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
	printf '\nFehler: %s\n' "$*" >&2
	exit 1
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
		--own-proxy)
			OWN_PROXY=1
			shift
			;;
		--update)
			ACTION=update
			shift
			;;
		--code)
			ACTION=code
			shift
			;;
		--start)
			# intern: nach dem Laden der neuesten Fassung dieses Skripts nur noch starten
			ACTION=start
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
		*) die "Unbekannte Option: $1 (Hilfe: ./docker-setup.sh --help)" ;;
		esac
	done
	if ! [[ $PORT =~ ^[0-9]+$ ]] || ((10#$PORT < 1 || 10#$PORT > 65535)); then
		die "Der Port muss eine Zahl zwischen 1 und 65535 sein."
	fi
	PORT=$((10#$PORT))
}

compose() {
	local files=(-f "$APP_DIR/docker-compose.yml")
	# Eigene Anpassungen in docker-compose.override.yml bleiben bei Updates erhalten
	if [[ -f $APP_DIR/docker-compose.override.yml ]]; then files+=(-f "$APP_DIR/docker-compose.override.yml"); fi
	docker compose --project-directory "$APP_DIR" "${files[@]}" "$@"
}

check_docker() {
	[[ -f $APP_DIR/docker-compose.yml ]] || die "docker-setup.sh muss im selben Ordner wie docker-compose.yml liegen."
	command -v docker >/dev/null || die "Docker ist nicht installiert. Anleitung: https://docs.docker.com/engine/install/"
	docker compose version >/dev/null 2>&1 || die "Docker Compose fehlt (Paket docker-compose-plugin). Anleitung: https://docs.docker.com/compose/install/"
	if ! docker info >/dev/null 2>&1; then
		if [[ $EUID -ne 0 ]]; then
			die "Kein Zugriff auf Docker. Bitte mit Administratorrechten starten: sudo ./docker-setup.sh"
		fi
		die "Docker läuft nicht. Bitte Docker starten (zum Beispiel: systemctl start docker) und das Skript erneut aufrufen."
	fi
}

# Zufällige Zeichenkette aus Hexadezimalziffern (BYTES Byte Zufall).
random_hex() {
	od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
}

# Erste IP-Adresse dieses Rechners, für den Vorschlag der Adresse.
local_address() {
	local address=
	address=$(hostname -I 2>/dev/null | awk '{print $1}') || true
	if [[ -z $address ]] && command -v ip >/dev/null; then
		address=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}') || true
	fi
	echo "${address:-localhost}"
}

ask_address() {
	local default_url host
	default_url="http://$(local_address):$PORT"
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
		die "Die Adresse muss mit http:// oder https:// beginnen und darf keinen Pfad enthalten (Beispiel: http://192.168.0.20:3000)."
	if [[ $BASE_URL == https://* && $OWN_PROXY -eq 0 ]]; then
		host=${BASE_URL#https://}
		[[ $host != *:* ]] ||
			die "Eine https-Adresse für das automatische Zertifikat darf keinen Port enthalten (Beispiel: https://urlaub.example.de)."
		[[ ! $host =~ ^[0-9.]+$ && $host == *.* ]] ||
			die "Für ein https-Zertifikat ist ein Domainname nötig (Beispiel: https://urlaub.example.de), keine IP-Adresse. Ohne eigene Domain bitte die http-Adresse nehmen."
	fi
}

write_env() {
	say "Konfiguration"
	: >"$ENV_FILE"
	chmod 600 "$ENV_FILE"
	{
		echo "# Erzeugt von docker-setup.sh am $(date +%F). Weitere Einstellungen: siehe README."
		echo "# Diese Datei gehört in die Datensicherung: Ohne denselben APP_SECRET lassen sich gespeicherte"
		echo "# Zugangsdaten (SMTP-Passwort, Client-Secret) nicht mehr entschlüsseln."
		echo "BASE_URL=$BASE_URL"
		echo "PORT=$PORT"
		echo "APP_SECRET=$(random_hex 32)"
		echo "POSTGRES_PASSWORD=$(random_hex 24)"
		echo "# Anzahl der täglichen Sicherungen im Ordner backups, die aufbewahrt werden"
		echo "BACKUP_KEEP=14"
		if [[ $BASE_URL == https://* ]]; then
			# Die Anwendung ist dann nur noch über den vorgeschalteten HTTPS-Dienst erreichbar
			echo "TRUST_PROXY=1"
			echo "BIND_ADDRESS=127.0.0.1"
			if [[ $OWN_PROXY -eq 0 ]]; then
				echo "DOMAIN=${BASE_URL#https://}"
				echo "COMPOSE_PROFILES=https"
			fi
		fi
	} >>"$ENV_FILE"
	info "Die Datei .env ist angelegt (Adresse: $BASE_URL)."
	if [[ $BASE_URL == https://* && $OWN_PROXY -eq 0 ]]; then
		info ""
		info "Für die https-Adresse holt Caddy automatisch ein Zertifikat von Let's Encrypt. Dafür muss"
		info "die Domain ${BASE_URL#https://} auf diesen Rechner zeigen, und die Ports 80 und 443 müssen"
		info "aus dem Internet erreichbar sein (Portfreigabe im Router)."
	fi
}

env_value() {
	sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

prepare_backup_dir() {
	mkdir -p "$BACKUP_DIR"
	chmod 700 "$BACKUP_DIR"
}

# Sichert die Datenbank, bevor eine neue Version sie verändern kann. Läuft die Datenbank nicht, gibt es nichts zu sichern.
backup_before_update() {
	say "Datenbank sichern"
	prepare_backup_dir
	if [[ -z $(compose ps --status running -q db 2>/dev/null) ]]; then
		info "Die Datenbank läuft gerade nicht, die Sicherung wird übersprungen."
		return
	fi
	local file
	file=$BACKUP_DIR/vor-update-$(date +%Y-%m-%d-%H%M%S).dump
	if ! compose exec -T db pg_dump -U urlaubskalender -Fc urlaubskalender >"$file"; then
		rm -f "$file"
		die "Die Sicherung vor dem Update ist fehlgeschlagen. Das Update wurde nicht durchgeführt."
	fi
	info "Gesichert in $file"
	# Nur die letzten fünf Sicherungen vor Updates aufbewahren (die Namen enthalten Datum und Uhrzeit)
	find "$BACKUP_DIR" -maxdepth 1 -name 'vor-update-*.dump' | sort -r | tail -n +6 | xargs -r rm -f --
}

# Lädt docker-compose.yml und dieses Skript in der neuesten veröffentlichten Fassung.
download_latest() {
	say "Neueste Version laden"
	command -v curl >/dev/null || die "curl fehlt. Bitte installieren (zum Beispiel: apt install curl) und erneut starten."
	local name tmp
	for name in docker-compose.yml docker-setup.sh; do
		tmp=$(mktemp "$APP_DIR/.$name.XXXXXX")
		if ! curl -fsSL "$DOWNLOAD/$name" -o "$tmp" || ! [[ -s $tmp ]]; then
			rm -f "$tmp"
			die "$name ließ sich nicht herunterladen ($DOWNLOAD/$name). Ist der Rechner mit dem Internet verbunden?"
		fi
		chmod 644 "$tmp"
		mv -f "$tmp" "$APP_DIR/$name"
	done
	chmod 755 "$APP_DIR/docker-setup.sh"
	info "docker-compose.yml und docker-setup.sh sind auf dem neuesten Stand."
}

# Fragt die Anwendung im Container ab: gibt das Ergebnis von /api/public als "ja" (Ersteinrichtung offen) oder
# "nein" aus; Fehlerstatus, wenn sie nicht antwortet.
setup_required() {
	compose exec -T app node -e '
		fetch("http://127.0.0.1:3000/api/public")
			.then(r => r.ok ? r.json() : Promise.reject())
			.then(j => { console.log(j.setupRequired ? "ja" : "nein"); }, () => process.exit(1));
	' 2>/dev/null
}

wait_until_ready() {
	local tries=0
	until setup_required >/dev/null; do
		tries=$((tries + 1))
		if ((tries > 60)); then
			compose logs --tail 30 app >&2 || true
			die "Die Anwendung antwortet nicht. Die letzten Meldungen stehen darüber."
		fi
		sleep 2
	done
}

show_code() {
	local required code
	required=$(setup_required) || die "Die Anwendung läuft nicht. Starten mit: ./docker-setup.sh"
	if [[ $required != ja ]]; then
		info "Die Ersteinrichtung ist abgeschlossen, ein Einrichtungs-Code wird nicht mehr gebraucht."
		return
	fi
	code=$(compose logs --no-log-prefix app 2>/dev/null | sed -n 's/^ *Einrichtungs-Code: *//p' | tail -n 1)
	if [[ -n $code ]]; then
		info "Ersteinrichtung: $(env_value BASE_URL)/setup"
		info "Einrichtungs-Code: $code"
	else
		info "Der Code steht nicht mehr im Protokoll. Ein Neustart erzeugt einen neuen:"
		info "  docker compose --project-directory $APP_DIR restart app   und danach   $APP_DIR/docker-setup.sh --code"
	fi
}

start() {
	prepare_backup_dir
	say "Programm herunterladen"
	compose pull --ignore-pull-failures
	say "Starten"
	compose up -d --remove-orphans ||
		die "Der Urlaubskalender ließ sich nicht starten. Häufige Gründe: keine Internetverbindung, das Programm ist
       (noch) nicht zum Herunterladen freigegeben (Meldung \"unauthorized\") oder ein Port ist schon belegt.
       Nach dem Beheben ./docker-setup.sh erneut starten."
	wait_until_ready
	info "Der Urlaubskalender läuft und startet künftig mit Docker automatisch."
	say "Fertig"
	info "Im Browser öffnen: $(env_value BASE_URL)"
	show_code
	info ""
	info "Neue Version holen:   $APP_DIR/docker-setup.sh --update"
	info "Tägliche Sicherungen: $BACKUP_DIR"
	info "Meldungen ansehen:    docker compose --project-directory $APP_DIR logs -f app"
}

main() {
	parse_args "$@"
	check_docker
	case $ACTION in
	code)
		[[ -f $ENV_FILE ]] || die "Noch nicht eingerichtet. Bitte zuerst ./docker-setup.sh starten."
		show_code
		;;
	update)
		[[ -f $ENV_FILE ]] || die "Noch nicht eingerichtet. Bitte zuerst ./docker-setup.sh starten."
		backup_before_update
		download_latest
		# Mit der gerade geladenen Fassung dieses Skripts weitermachen
		exec "$APP_DIR/docker-setup.sh" --start
		;;
	start)
		[[ -f $ENV_FILE ]] || die "Noch nicht eingerichtet. Bitte zuerst ./docker-setup.sh starten."
		start
		;;
	install)
		if [[ -f $ENV_FILE ]]; then
			say "Konfiguration"
			info "Die vorhandene Datei .env bleibt unverändert, ebenso die Daten."
		else
			ask_address
			write_env
		fi
		start
		;;
	esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
	main "$@"
fi
