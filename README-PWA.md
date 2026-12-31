# KURG R3 v3 – iPhone-webapp (PWA) via GitHub Pages

Status: **technisch geverifieerd, nog niet op een echte iPhone getest.**

## Wat is het
De KURG R3 v3 Web-synth (baseline `web-0.1.0-h2.1`, WASM SHA-256 `7da03aaa…44c0`) als installeerbare, offline werkende webapp.
Geen Mac, Xcode, Apple-account of App Store nodig.

## Hoe de site wordt gebouwd
`python tools/build_site.py` maakt `site/` uit `pwa/source/KURG_R3v3_Web_H2.html`:
- de blokken met WASM, AudioWorklet en hostruntime worden ongewijzigd overgenomen (de build stopt als de WASM-hash afwijkt);
- één gelabelde patch (**PWA-P1**) in `kurgStartEngine`: een optionele `ctx`-parameter, zodat de AudioContext in de tap-handler kan worden gemaakt en hervat (iOS). DSP, parameter-ID's en presets zijn niet aangeraakt;
- de UI-laag van de baseline wordt vervangen door `pwa/app.js` + `pwa/template.html` (touch, multi-touch, veilige zones);
- `manifest.webmanifest`, iconen, `.nojekyll` en `sw.js` (precache-lijst en versienummer automatisch) worden toegevoegd.

Controles: `python tools/check_site.py` (manifest, iconen, precache, geen externe URL's, relatieve paden) en `node tests/engine_smoke.mjs` (engine laadt, 128 programma's, bank export/import).

## Publiceren (aparte publieke repo)
De broncode blijft in deze privérepo. Alleen de gebouwde `site/` gaat naar een aparte publieke repo, en GitHub Pages serveert de app vanuit die repo.

⚠️ De gecompileerde synth (WASM en JS) is in de publieke repo voor iedereen leesbaar en te downloaden. De C++-broncode blijft privé.

**Eenmalig instellen**
1. Maak op GitHub een nieuwe **publieke** repo, bijvoorbeeld `kurg-r3-app`, met een README zodat de branch `main` bestaat.
2. Maak een **fine-grained personal access token**: *Settings → Developer settings → Fine-grained tokens*. Kies *Only select repositories* → `kurg-r3-app`, met de permissie *Contents: Read and write*. Geef het token een vervaldatum.
3. Ga in de **privérepo** naar *Settings → Secrets and variables → Actions*:
   - Secret `PUBLIC_PAGES_TOKEN` = het token
   - Variabele `PUBLIC_PAGES_REPO` = `<gebruiker>/kurg-r3-app`
4. Start in de privérepo de workflow **PWA – publiceer naar publieke repo** (*Actions → Run workflow*) of push naar `feature/pwa-pages`.
5. Ga in de **publieke** repo naar *Settings → Pages → Source: Deploy from a branch → main / (root)* en sla op.
6. Na ongeveer een minuut staat de app op `https://<gebruiker>.github.io/kurg-r3-app/`.

**Workflows**
- `pages.yml`: bouwt en controleert alleen, en publiceert niet. Draait bij push en pull requests.
- `pages-public-repo.yml`: bouwt, controleert en pusht `site/` naar `main` van de publieke repo. Als een controle faalt, wordt er niets gepubliceerd.

## Nieuwe versie uitrollen
Push naar `feature/pwa-pages` of start *PWA – publiceer naar publieke repo* handmatig. De service worker krijgt automatisch een nieuwe cachenaam. In de app verschijnt "Nieuwe versie beschikbaar, herstart de app". Tik op *Herstart* of sluit de app en open hem opnieuw.

## Op het beginscherm zetten (iPhone)
Open de URL in Safari → deelknop → **Zet op beginscherm** → *Voeg toe*. Start de app daarna altijd vanaf het beginscherm.

## Opslag
Programma's die je met *Schrijf naar huidig slot* opslaat (en geïmporteerde .syx- en JSON-bestanden) komen als bank in `localStorage`. Een app op het beginscherm heeft eigen opslag. Die valt niet onder de 7-dagenregel voor Safari-tabbladen, maar wordt gewist als je de app verwijdert. Maak daarom regelmatig een **Back-up (JSON)** via *Programma's*.
Een programma dat je alleen bewerkt maar niet schrijft, blijft net als in de baseline alleen in de huidige sessie bewaard.

## Bekende beperkingen
- **Geen Web MIDI** op iPhone (ook niet in Chrome of Edge). Het schermtoetsenbord is de invoer. Op desktop wordt MIDI gebruikt als het beschikbaar is.
- **Geen achtergrondaudio:** bij vergrendelen of wisselen van app stopt het geluid. Alle noten worden losgelaten. Tik daarna om te hervatten.
- Het manifest kan de schermrichting op iOS niet vastzetten. Liggend is de hoofdweergave; staand toont een hint.
- Geen trilfeedback (`navigator.vibrate` bestaat niet op iOS).
- Scherm-wake-lock alleen als het systeem dat ondersteunt (vanaf iOS 18.4, als beginscherm-app). Anders gebeurt er stil niets.
- Safari 16.4+ is nodig om de stilteschakelaar te omzeilen (`navigator.audioSession`).
- De worklet uit de baseline maakt per audioblok kleine typed-array-views aan. Dat is beschermde code en is niet gewijzigd. Let op hoorbare haperingen (zie test 4).

## Handmatige testlijst op iPhone
1. Open de Pages-URL in Safari, tik op "Tik om te starten" en controleer of er geluid komt.
2. Zet de zijschakelaar op stil en controleer of er nog steeds geluid is.
3. Zet de app op het beginscherm, schakel vliegtuigmodus in en start opnieuw. De app moet offline werken.
4. Speel akkoorden met meerdere vingers en een glissando. Controleer of er geen zoom, scroll of tekstselectie optreedt en of er geen haperingen zijn.
5. Draai het scherm en controleer of niets onder de notch, het Dynamic Island of de home-indicator valt.
6. Push een kleine wijziging en controleer of de nieuwe versie na een herstart van de app verschijnt.
7. Controleer na een telefoontje of een melding dat de audio met een tik hervat en dat er geen noten blijven hangen.
8. Schrijf een programma, sluit de app volledig en open hem opnieuw: het programma moet er nog zijn. Maak een JSON-back-up en zet hem terug.
