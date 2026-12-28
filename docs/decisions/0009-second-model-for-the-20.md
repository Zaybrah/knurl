# 0009. A second model checks which number is the 20

- Status: accepted
- Date: 2026-12-28

## Context

When the board hangs turned in the camera picture, or the phone leans, the camera model can take another number for the 20. Then every dart gets a wrong score. The page checked that by letting the same model look twice more at the picture, a little turned. Model 0.4.0 goes for wires near the top, whatever number they have, so it often confirms its own mistake: on ten real boards, turned by a computer, it counted with a wrong 20 in 131 of 2,984 looks, without asking.

Another model has learned to read the numbers on turned boards. As a dart counter it failed its tests, so it can't take the place of 0.4.0.

## Decision

- **0.4.0 counts the darts. The second model only checks the 20:** [check of the 20, model 0.1.0](https://github.com/Zaybrah/knurl/releases/tag/check-20-v0.1.0). It looks six times: with the found 20 at the top and 35 degrees to each side, and the same upside down. The rules are in `packages/detector-onnx/src/second-opinion.ts`. On the same ten boards it let no wrong 20 through.
- **Without its answer nothing is approved.** When the server doesn't have it, when it can't be loaded or when it takes longer than 10 seconds, the page asks which number is the 20. What a person says is never overruled: after "Another number" only a phone or a board that moved can take the question away. One of the four points of the board has to be more than 30 mm from where it was then, which is also a turn of 10 degrees. A bump isn't enough, and neither is a check that was still running.
- **It runs in the ONNX Runtime that the first model already uses,** as a second session, and is released after the check.
- **A note in the browser's storage** says that the check is going on. A browser that runs out of memory closes the page without a word, and may open it again. When the note is still there at the next start, the check is off on that phone until somebody tries it again. So that can happen once, and not again and again.

## Why not in a worker

A worker gives all its memory back when it is closed, and it might fail alone. But each new worker loads ONNX Runtime again. Around the third time, Chromium's memory for the page rose to about 2.5 GB for some seconds, and that could be in the middle of a game.

Peak of the page during twenty checks in a row, with counting between them, on a PC with full Chromium limited to 4 processors. With only the counting model it is about 250 to 280 MB.

|                                | With the graphics card | Processor only |
| ------------------------------ | ---------------------- | -------------- |
| A worker for each check        | 2,458 MB               | 2,665 MB       |
| **In the runtime of the page** | **496 MB**             | **671 MB**     |
| One worker that stays          | 567 MB                 | 779 MB         |

After about ten checks the page keeps 170 to 180 MB more than before, and after 60 it is still that. **None of this was measured on a phone.**

These figures are from a small test page. **The whole app needs more:** on a PC without the graphics card the camera page went up to 1,182 MB at later checks, and up to 921 MB without the second model.

## Consequences

- A camera phone downloads about 12.5 MB more, once.
- **A server needs both files.** With only the first one, the page asks at every start and each time the phone has moved.
- It asks a little more often about a board that hangs straight: 25% of the looks, where it was 21%.
- When a phone runs out of memory during the check, it loses the page and not only the check.
- The first model can be replaced without this one, and the other way round. A new first model has to be measured together with it again.
