# Screen mockups (Graphite)

Every first-version screen as static HTML/CSS, shown as one story: room KX7P, a 501 game, Gerrit throwing with 81 left. These are mockups, not app code. The app is built from `packages/ui` (`@knurl/ui`), which holds the same tokens and component CSS and is the source of truth for values. `ui/` here is a copy for the mockups.

| Files | Screens |
| --- | --- |
| `landing.html` | Public demo landing page (responsive) |
| `tv-room*.html` | Room lobby with QR code, with and without phones |
| `phone-join*.html`, `phone-connecting.html`, `phone-role.html`, `phone-new-game.html` | Joining, role picker, game setup |
| `tv-x01-1p/2p/6p.html`, `tv-cricket.html`, `tv-disconnected.html`, `tv-leg-won.html`, `tv-match-won.html` | TV scoreboard |
| `remote*.html` | Phone remote: tap the board, two-tap correction, undo, offline |
| `camera-*.html` | Camera setup and watching |
| `stats*.html` | Stats, empty and loading |

## Screenshots

`pwsh design/screens/shoot.ps1 [name ...]` writes PNGs to `shots/` with headless Edge or Chrome. TV pages are 1920×1080, phone pages 390×844 at 2×, and `landing.html` is shot full length at 1440. Headless Edge won't lay a page out narrower than about 500 px, so `landing-phone.png` was taken with a device-emulating tool at 390 px.

## Assets

- Archivo: SIL Open Font License 1.1 (`ui/fonts/OFL-Archivo.txt`).
- Icons: Lucide (ISC), inlined into `ui/icons.js` by `ui/build-icons.mjs`; sources and licence notes in `ui/icons/icons-credits.json`.
- The QR code encodes `http://192.168.1.20:8080/r/KX7P` (sample data), made with segno.
