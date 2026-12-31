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
- **It is only loaded once the board is in view, and at the earliest 3 seconds after the first look.** Some time after the start a browser rebuilds what is used a lot, and that takes the most memory. Until the check is done the camera looks about twice a second: nothing counts then anyway. So the camera starts a few seconds later.
- **A note in the browser's storage** says that the check is going on. A browser that runs out of memory closes the page without a word, and may open it again. When the note is still there at the next start, the check is off on that phone until somebody tries it again. So that can happen once, and not again and again. The note says in which build of ONNX Runtime it was ([0010](0010-builds-of-onnx-runtime.md)): in another build, that can need less memory, the phone tries it once more by itself.

## The page remembers a "20" for an evening

Of 46 boards that hang straight, 12 get the question often or always, because the second model finds the same 20 with the picture upside down as well. A less strict rule let wrong numbers through, so the check stays as it is. Instead the phone remembers that somebody pressed "20", for 12 hours and also after a reload.

- **The check still runs at each start.** What somebody said only counts when the check isn't sure whether the picture is upside down. When it finds another 20, when the board hangs too slanted or when it can't be done, the page asks.
- **It has to find the same as then:** the 20 of the first model and all six angles of the second one within 4 degrees, and the board in the same place within 10 mm.
- **The second model has to be surer of the picture as it is than upside down,** on average, at the press and now. The angles don't tell those two apart: on some boards it finds a 20 at the top whatever is there. So when it wasn't surer at the press, nothing is kept.
- **There is a way back.** Before this a reload was the only way out of a "20" that was pressed by mistake. "Ask again" under Camera settings forgets it, and then no check takes the question away until somebody answers or the phone is moved. An answer that was taken back is gone in every tab with the camera page.

**What it was measured on:** photos of 12 boards that are asked about often, turned by a computer, with imitated light. On the half that wasn't used to choose the limits, 0 of 4,357 comparisons with a phone that was turned meanwhile used a wrong number, and 96% of the right answers were used again. With the place alone it was up to 1.7% wrong, with the angles alone 7.2%. No real phone. On a few boards it hardly helps, because the second model finds another 20 there.

## A phone that sags

On the first real evening the phone sagged on its stand, about 1 mm a minute on the board. After a while the board stood at the edge of the 10 mm that the page allowed, and trembled across it. Each time it was over the edge a check was asked for, and one look later it was back. So the second model was loaded 25 times in a minute, for nothing. A bit further, and the page would have asked which number is the 20 in the middle of the game.

- **The place where it counts goes along with the board, at most 5 mm a minute,** and only while the board is in view. Somebody who turns the phone, also slowly in five minutes, is far faster than that. Then the page checks first, as before.
- **After 10 mm it checks again, beside the counting,** one look at a time between the others. When it isn't sure it goes on, and tries again after a minute. When it finds another 20 it stops and asks. When the phone moved in the meantime, that check doesn't count and begins anew.
- **After 30 mm in all without a check that agrees, people are asked,** but only between two turns, with an empty board.
- **When three of the four points are where they were and the fourth isn't, somebody is in front of the board.** Such a look doesn't count, and starts no check. A phone that moves takes all four along. When it stays so for 4 seconds, the page checks as before: otherwise a point that the model keeps seeing wrong would stop the counting without a word.
- **What the phone remembers of a "20" goes along too.**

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
