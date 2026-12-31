# 0010. Give each phone the build of ONNX Runtime that suits it

- Status: accepted
- Date: 2026-12-31

## Context

The camera model runs in ONNX Runtime, which comes in builds. Until now every phone got `asyncify`: it can use the graphics chip, and it works in every browser.

On 30 December 2026 the camera page closed by itself on an iPhone, three times within a minute of opening. Safari says nothing about why. An iPhone closes a page that needs too much memory, and that is the most likely cause. **It hasn't been proven on that phone.**

**What we measured,** in WebKit, the engine of Safari, on a Windows PC and without a graphics chip:

| Build                      | Highest memory of the page, three times | One look |
| -------------------------- | --------------------------------------- | -------- |
| `asyncify`                 | 1,265, 1,337 and 1,275 MB               | 137 ms   |
| `jspi`                     | 606, 629 and 632 MB                     | 137 ms   |
| `plain` (no graphics chip) | 590, 637 and 636 MB                     | 138 ms   |

Some time after the start, a browser optimises the parts that are used a lot. With that turned off in WebKit, `asyncify` stays at 639 MB. Others reported the same for other files that were made like it ([WebKit bug 304810](https://bugs.webkit.org/show_bug.cgi?id=304810)). In Chromium, `jspi` had a smaller peak too: 1.2 GB for about a second, against up to 2.0 GB.

`jspi` finds the same darts: on 214 of 214 photos, and it gave the same answer in 40 of 40 checks of the 20.

## Decision

- **`jspi` for each browser that can run it:** Chrome and Edge from 137, Firefox from 153 and Safari from 27.
- **`asyncify` for every other browser,** and when `jspi` doesn't start, for example because the graphics chip is there but doesn't work in it. Two builds right after each other are the heaviest start there is. So the phone remembers that for 12 hours and goes straight to `asyncify`, until there is a new version of Knurl or of ONNX Runtime.
- **`plain` when the browser closed the page twice in a row** within 2 minutes of opening. That lasts for 12 hours, or until somebody presses **Try full speed again** under Camera settings. Then it is slower, but it counts. It never goes back by itself in that time, so the page can't keep closing for this reason.
- **When a build stops working in the middle of a game, the same build is loaded anew.** It is on the phone already, also without a connection.
- **A phone only downloads the build that it uses.** The server has all three: 62 MB, and 11 MB of compressed copies.
- **`?runtime=jspi`, `asyncify` or `plain`** behind the address of the camera page tries one, for that page only.

## What this costs

- `jspi` is new in ONNX Runtime and in Safari, so it can have mistakes that nobody has met yet.
- There are three builds to test when ONNX Runtime is updated.
- A page that is lost for another reason, such as an empty battery, also counts. It takes two in a row, both soon after opening, before anything changes.
