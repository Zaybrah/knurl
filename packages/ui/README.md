# @knurl/ui

Knurl's design system: the Graphite look as CSS tokens, base component styles and a few React primitives. Screens live in the apps and use these.

## Use

Import the styles once at the app root and put `k-app` on the root element:

```tsx
import "@knurl/ui/styles.css";
import { Board, Button, DartSlots, Score } from "@knurl/ui";

<body className="k-app">
```

`styles.css` loads `tokens.css` (every colour, size, radius, shadow and duration as a `--k-*` CSS variable) and `components.css` (the `k-` classes). Use the tokens for anything you style yourself; don't add raw colours or sizes.

## What's here

| Export                     | What it is                                                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Board`                    | Tap-the-board input. `onSelect({ segment, x, y })` gives the segment from `@knurl/rules` and the real board position in mm (bull at the origin, y down). Taps outside the double ring select `"MISS"`. Every area has `data-segment`. |
| `DartSlots`                | The three darts of a visit. Tap a thrown dart, then the board, to correct it.                                                                                                                                                         |
| `Score`                    | The big remaining-score number, in phone and TV sizes.                                                                                                                                                                                |
| `Button`                   | Primary (brass, one per screen), secondary, ghost and danger; 48 or 56 px high.                                                                                                                                                       |
| `Legs`                     | One dot per leg needed, filled when won.                                                                                                                                                                                              |
| `Banner`                   | Connection and error notices.                                                                                                                                                                                                         |
| `spokenSegment`            | `"T20"` to `"treble 20"`, for screen reader labels.                                                                                                                                                                                   |
| `toDisplay`, `fromDisplay` | Convert between real board mm and where a point is drawn on `Board`.                                                                                                                                                                  |

The board's rings are drawn wider than real so they are easy to hit with a thumb. Taps are converted back to real millimetres before `segmentAt()` is asked, so stats and heatmaps get true positions. Clicking a `segmentCenter()` position on the drawn board (in viewBox units) still hits that segment, which end-to-end tests can rely on.

The full design spec, with layout rules for TV and phone, motion and accessibility, is kept alongside the screen mockups; the CSS here is the source of truth for values.

## Font

Archivo (variable weight and width) is bundled under the SIL Open Font License 1.1; see `src/fonts/OFL-Archivo.txt`.
