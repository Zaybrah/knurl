# Design direction mockups

Graphite was chosen, with real board colours on the phone remote; the full screens are in `../screens/`. These are the three candidate looks for Knurl, each shown as the TV scoreboard during a 501 leg and the phone remote with tap-the-board scoring. These are static HTML/CSS mockups, not app code.

| Folder | Direction | Idea |
|---|---|---|
| `graphite/` | A · Graphite (chosen) | A precision instrument: graphite, steel greys and one brass accent. The thrower's score dominates; the others sit in a side rail. |
| `sisal/` | B · Sisal | The pub chalkboard, rebuilt in the board's own colours: chalk on black, red and green. One column per player with the scored/left trail. |
| `floodlit/` | C · Floodlit | Broadcast lanes: every player owns a colour, and the thrower's lane is lit in it. |
| `distance/` | Squint test | All three scoreboards shrunk and softened, roughly how a 43-inch TV reads from 3 m. |

The same moment is shown everywhere: leg 3 of a first-to-3, Gerrit on 81 after a T20 with two darts left (checkout T19 D12), Sanne on 132, Joost on 207.

## Viewing and screenshots

Open any `tv.html` or `phone.html` in a browser. `tv.html` is drawn for 1920×1080, `phone.html` for 390×844.

```
pwsh design/mockups/shoot.ps1            # all folders
pwsh design/mockups/shoot.ps1 sisal      # one folder
```

The script uses headless Edge or Chrome and writes PNGs to `shots/` (phones at 2× pixel density). Run `distance` after the others, since it reads their shots.

## Notes

- `shared/board.js` draws the tappable board. Its rings are widened for thumbs and are not to scale: a real treble ring is about 5% of the board's radius, too thin to hit with a finger.
- Fonts in `fonts/` (Archivo, Anton, Public Sans, Instrument Sans) are under the SIL Open Font License 1.1; the licence texts are next to them.
