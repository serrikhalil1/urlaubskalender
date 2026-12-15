#!/usr/bin/env bash
# Urlaubskalender – Einrichtung mit Docker.
#
# Aufruf im Ordner mit docker-compose.yml:
#   ./docker-setup.sh            erste Einrichtung oder erneuter Start
#   ./docker-setup.sh --update   neue Version holen und neu starten
#   ./docker-setup.sh --code     Einrichtungs-Code erneut anzeigen
#
# Beim ersten Aufruf legt das Skript die Datei .env mit Adresse und zufälligen Passwörtern an. Eine vorhandene
# .env bleibt unverändert, ebenso die Daten in der Datenbank.
set -Eeuo pipefail
umask 077
trap 'printf "\nAbgebrochen in Zeile %s. Die Meldung darüber nennt den Grund.\n" "$LINENO" >&2' ERR

APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ENV_FILE=$APP_DIR/.env

BASE_URL=
PORT=3000
ASSUME_YES=0
ACTION=install

usage() {
	cat <<EOF
Aufruf: ./docker-setup.sh [Optionen]

  --base-url ADRESSE   Adresse, unter der die Anwendung im Browser aufgerufen wird,
                       zum Beispiel http://192.168.0.20:3000
  --port NUMMER        Port auf diesem Rechner (Standard: 3000)
  --update             neue Version herunterladen und neu starten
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
		--update)
			ACTION=update
			shift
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
		*) die "Unbekannte Option: $1 (Hilfe: ./docker-setup.sh --help)" ;;
		esac
	done
	if ! [[ $PORT =~ ^[0-9]+$ ]] || ((10#$PORT < 1 || 10#$PORT > 65535)); then
		die "Der Port muss eine Zahl zwischen 1 und 65535 sein."
	fi
	PORT=$((10#$PORT))
}

compose() {
	docker compose --project-directory "$APP_DIR" -f "$APP_DIR/docker-compose.yml" "$@"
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
	local default_url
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
}

write_env() {
	say "Konfiguration"
	: >"$ENV_FILE"
	chmod 600 "$ENV_FILE"
	{
		echo "# Erzeugt von docker-setup.sh am $(date +%F). Weitere Einstellungen stehen in .env.example."
		echo "# Diese Datei gehört in die Datensicherung: Ohne denselben APP_SECRET lassen sich gespeicherte"
		echo "# Zugangsdaten (SMTP-Passwort, Client-Secret) nicht mehr entschlüsseln."
		echo "BASE_URL=$BASE_URL"
		echo "PORT=$PORT"
		echo "APP_SECRET=$(random_hex 32)"
		echo "POSTGRES_PASSWORD=$(random_hex 24)"
		if [[ $BASE_URL == https://* ]]; then echo "TRUST_PROXY=1"; fi
	} >>"$ENV_FILE"
	info "Die Datei .env ist angelegt (Adresse: $BASE_URL)."
}

env_value() {
	sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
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
		info "  docker compose restart app   und danach   ./docker-setup.sh --code"
	fi
}

start() {
	say "Programm herunterladen"
	compose pull --ignore-pull-failures
	say "Starten"
	compose up -d --remove-orphans ||
		die "Der Urlaubskalender ließ sich nicht starten. Häufige Gründe: keine Internetverbindung, das Programm ist
       (noch) nicht zum Herunterladen freigegeben (Meldung \"unauthorized\") oder Port $(env_value PORT) ist schon belegt.
       Nach dem Beheben ./docker-setup.sh erneut starten."
	wait_until_ready
	info "Der Urlaubskalender läuft und startet künftig mit Docker automatisch."
	say "Fertig"
	info "Im Browser öffnen: $(env_value BASE_URL)"
	show_code
	info ""
	info "Neue Version holen: ./docker-setup.sh --update"
	info "Meldungen ansehen:  docker compose logs -f app"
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
