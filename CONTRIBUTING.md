# Mitarbeit

## Entwicklung

Voraussetzung ist Node.js ab Version 22 (siehe „Lokal ausprobieren“ in der [README](README.md)).

```bash
npm install
npm run dev      # Server mit projektlokalem PostgreSQL
npm test         # alle Tests
```

Commit-Nachrichten folgen [Conventional Commits](https://www.conventionalcommits.org/de/), zum Beispiel
`feat(kalender): …`, `fix(auth): …`, `docs: …`. Bei jedem Push und Pull Request laufen auf GitHub die Tests und
`shellcheck` für die Installationsskripte.

## Neue Version veröffentlichen

Eine veröffentlichte Version wird nie nachträglich verändert. Korrekturen erscheinen als neue Version.

1. Versionsnummer nach [Semantic Versioning](https://semver.org/lang/de/) festlegen: Fehlerbehebung → `1.1.1`,
   neue Funktion → `1.2.0`, inkompatible Änderung → `2.0.0`.
2. In `CHANGELOG.md` einen Abschnitt `## [X.Y.Z] - JJJJ-MM-TT` anlegen und den Vergleichslink unten ergänzen.
3. In `package.json` die Version anpassen (`npm version X.Y.Z --no-git-tag-version`).
4. Committen, dann Tag setzen und hochladen:

   ```bash
   git tag -a vX.Y.Z -m "Urlaubskalender X.Y.Z"
   git push origin main vX.Y.Z
   ```

Der Workflow [`release.yml`](.github/workflows/release.yml) prüft dann alles, baut das Docker-Image
(`ghcr.io/serrikhalil1/urlaubskalender:X.Y.Z` und `latest`) und legt das GitHub-Release an. Dessen Text kommt aus
dem Abschnitt in `CHANGELOG.md`; angehängt sind `get.sh`, `docker-setup.sh` und `docker-compose.yml` mit fester
Image-Version. Installationen und Updates laden genau diese Dateien.
