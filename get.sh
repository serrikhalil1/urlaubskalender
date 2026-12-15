#!/usr/bin/env bash
# Urlaubskalender – Installation mit einem Befehl:
#
#   curl -fsSL https://github.com/serrikhalil1/urlaubskalender/releases/latest/download/get.sh | sudo bash
#
# Das Skript fragt, ob der Urlaubskalender mit Docker oder direkt auf diesem Rechner laufen soll, lädt die
# neueste veröffentlichte Version nach /opt/urlaubskalender und startet die passende Einrichtung
# (docker-setup.sh oder install.sh). Erneut aufgerufen, aktualisiert es eine vorhandene Installation.
set -Eeuo pipefail
umask 022

REPO=${URLAUB_REPO:-https://github.com/serrikhalil1/urlaubskalender.git}
# Hier liegen die Dateien der neuesten veröffentlichten Version (nicht der Entwicklungsstand auf main).
DOWNLOAD=${URLAUB_DOWNLOAD:-https://github.com/serrikhalil1/urlaubskalender/releases/latest/download}
TARGET=${URLAUB_DIR:-/opt/urlaubskalender}

say() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
	printf '\nFehler: %s\n' "$*" >&2
	exit 1
}

# Eingaben kommen von der Tastatur, nicht aus der Pipe, über die dieses Skript selbst ankommt.
ask() { # ask FRAGE STANDARD -> Antwort auf stdout
	local answer
	read -r -p "    $1 " answer </dev/tty
	echo "${answer:-$2}"
}

# "j" oder "y" bestätigt, "n" oder Enter lehnt ab, alles andere wird erneut gefragt.
confirm() {
	local answer
	while true; do
		answer=$(ask "$1 [j/N]" n)
		case $answer in
		[jJyY]*) return 0 ;;
		[nN]*) return 1 ;;
		*) info "Bitte j (ja) oder n (nein) eingeben." ;;
		esac
	done
}

apt_install() {
	command -v apt-get >/dev/null || die "Bitte $* installieren und den Befehl erneut starten."
	export DEBIAN_FRONTEND=noninteractive
	apt-get update
	apt-get install -y "$@"
}

has_docker() {
	command -v docker >/dev/null && docker compose version >/dev/null 2>&1
}

choose_method() {
	if [[ -f $TARGET/docker-compose.yml && ! -d $TARGET/.git ]]; then
		info "In $TARGET ist der Urlaubskalender mit Docker eingerichtet. Er wird aktualisiert."
		METHOD=docker
		return
	fi
	if [[ -d $TARGET/.git ]]; then
		info "In $TARGET ist der Urlaubskalender direkt eingerichtet. Er wird aktualisiert."
		METHOD=direct
		return
	fi
	local choice
	say "Wie soll der Urlaubskalender laufen?"
	if has_docker; then
		info "1) Mit Docker (empfohlen, Docker ist schon installiert)"
	else
		info "1) Mit Docker (empfohlen, Docker wird dafür installiert)"
	fi
	info "2) Direkt auf diesem Rechner (Debian oder Ubuntu, ohne Docker)"
	while true; do
		choice=$(ask "Auswahl [1]:" 1)
		case $choice in
		1) METHOD=docker ;;
		2) METHOD=direct ;;
		*)
			info "Bitte 1 oder 2 eingeben."
			continue
			;;
		esac
		break
	done
}

install_docker() {
	has_docker && return
	say "Docker"
	info "Docker ist nicht installiert."
	confirm "Docker jetzt mit dem offiziellen Skript von get.docker.com installieren?" || die "Ohne Docker geht es auf diesem Weg nicht weiter."
	local setup
	setup=$(mktemp)
	curl -fsSL https://get.docker.com -o "$setup"
	sh "$setup"
	rm -f "$setup"
	systemctl enable --now docker >/dev/null 2>&1 || true
	has_docker || die "Docker ließ sich nicht installieren."
}

run_docker() {
	install_docker
	say "Dateien laden"
	mkdir -p "$TARGET"
	curl -fsSL "$DOWNLOAD/docker-compose.yml" -o "$TARGET/docker-compose.yml"
	curl -fsSL "$DOWNLOAD/docker-setup.sh" -o "$TARGET/docker-setup.sh"
	chmod 755 "$TARGET/docker-setup.sh"
	info "Gespeichert in $TARGET"
	if [[ -f $TARGET/.env ]]; then
		"$TARGET/docker-setup.sh" --update </dev/tty
	else
		"$TARGET/docker-setup.sh" </dev/tty
	fi
}

run_direct() {
	if ! command -v git >/dev/null; then
		say "Git"
		info "Git wird zum Herunterladen gebraucht und ist nicht installiert."
		confirm "Git jetzt installieren?" || die "Ohne Git geht es auf diesem Weg nicht weiter."
		apt_install git
	fi
	say "Programm laden"
	if [[ -d $TARGET/.git ]]; then
		git -C "$TARGET" fetch --quiet --tags --force origin
	else
		[[ ! -e $TARGET ]] || die "$TARGET ist schon vorhanden, aber keine Installation des Urlaubskalenders. Bitte den Ordner prüfen."
		git clone --quiet "$REPO" "$TARGET"
	fi
	# Die neueste veröffentlichte Version (höchste Versionsnummer vX.Y.Z), nicht der Entwicklungsstand
	local version
	version=$(git -C "$TARGET" tag -l 'v*' --sort=-v:refname | awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !found { print; found = 1 }')
	[[ -n $version ]] || die "Es gibt noch keine veröffentlichte Version."
	git -C "$TARGET" -c advice.detachedHead=false checkout --quiet "$version"
	info "Version $version in $TARGET"
	"$TARGET/install.sh" </dev/tty
}

main() {
	[[ $EUID -eq 0 ]] || die "Bitte mit Administratorrechten starten: curl -fsSL $DOWNLOAD/get.sh | sudo bash"
	[[ -r /dev/tty ]] || die "Dieses Skript braucht eine Eingabemöglichkeit (Terminal)."
	command -v curl >/dev/null || apt_install curl ca-certificates
	say "Urlaubskalender installieren"
	choose_method
	case $METHOD in
	docker) run_docker ;;
	direct) run_direct ;;
	esac
}

# Erst ausführen, wenn das ganze Skript geladen ist (wichtig bei "curl … | bash").
main "$@"
