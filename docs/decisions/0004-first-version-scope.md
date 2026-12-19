# 0004. First-version scope: local play, self-hosting and a public demo site

- Status: accepted
- Date: 2026-12-19

## Context

The research proposed local play first and online play later. Gerrit also wants people to be able to try Knurl without installing anything.

## Decision

The first version includes:

- **Local play:** phones in one home act as camera, scoreboard (on a TV or laptop) and remote, joined to a room. X01 and Cricket, auto-scoring from the phone camera with quick manual correction, and manual scoring as a fallback.
- **Self-hosting:** run the whole thing on your own machine with a single Docker Compose setup.
- **A public demo site** running the same software, so anyone can try it in a browser.

Not in the first version: online play between homes, bridges to existing systems such as Autodarts, and native app wrappers. A native wrapper later is acceptable if the web app hits iOS camera limits.

Before the platform is built, a detection spike tests accuracy and speed in the phone browser. Test devices are a recent iPhone and an Android phone, with **no light ring**, so accuracy targets must hold under ordinary room lighting.

## Consequences

- The demo site needs hosting, a privacy policy and some abuse protection, even without online play.
- Without a light ring in testing, the spike's results are closer to what most new users will see, but accuracy may be lower than published figures.
