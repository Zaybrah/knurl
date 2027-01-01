# Made-up darts in photos of real boards

Photos of real, empty boards have real wear, light and walls. These scripts put made-up darts in them, with a shadow that fits the light of the photo. The labels are exact, because the place of each dart is chosen first.

**No photos are in this repository.** You need your own, or photos with a licence that fits what you publish. A model that learns from CC BY-SA photos should get that licence too.

```powershell
$env:KNURL_REAL = '<folder with backs.json>'; $env:KNURL_MADE_UP = '<folder for the pictures>'
python real_boards/scenes.py real1 6000 8181        # the recipe: which photo, camera, light and darts
python real_boards/make.py real1 --device OPTIX     # the pictures and real1.pkl; without a video card: CPU
python train.py ... --fixed_share --made_share 0.30 --board_sets real1 --board_share 0.15 --turned
python test_real_boards.py
```

- **`scenes.py`** fixes everything about a picture with its own seed. So a set to test with can be locked, with a SHA-256 of `scenes.json`, before anything is rendered. `--kind check` uses other flights, colours and words than the training.
- **`make.py`** works in portions and can be stopped and started again. It renders in Blender (`render.py`), and `paste.py` lays the darts over the photo: with its colour, contrast, softness and grain, measured in the photo itself.
- **The board hides the part of a point that is inside it.** In the pictures of models 0.4.0 and 0.5.0 it didn't, and those darts run on a few mm past their mark. `--inside` still draws them like that, only to make those pictures again. `test_mark.py` checks it, with Blender.
- **For a new training, run `as_real.py <folder>/scenes.json` after `scenes.py`.** It lets points show as much as on two real boards, 5 to 28 mm, and makes the dark spot around them as small as on real ones. Nothing else in the recipe changes. Without it the pictures are as for models 0.4.0 and 0.5.0.
- **15% of the pictures have no darts.** In 7 of 10 others the darts are close together, as in a real turn.

## backs.json

A list with one entry for each photo:

| Field                 | What                                                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `board`, `file` | its name, which board it shows, and the file in `KNURL_REAL`                                                                                                                                               |
| `pictures`            | how many pictures to make of it at most                                                                                                                                                                    |
| `cal`                 | the four points of the board in pixels: the outer edge of the double ring at the wires 5/20, 17/3, 8/11 and 13/6                                                                                           |
| `im`, `mm`            | points in pixels and on the board in mm (x to the right, y down), for the camera. The four points will do                                                                                                  |
| `centre`, `long`      | the middle and the longest side of the whole photo, in the pixels of `file`                                                                                                                                |
| `lamp`                | `kind` (lamp, ring or flash), `angle` (0 is above, 90 is right), `aside` and `height` in mm, `size` of the lamp in mm, and `ambient`: the part of the light that comes from everywhere and casts no shadow |
| `wall`                | true when there is a wall behind the board and no surround: then no shadow falls past the edge                                                                                                             |
| `aged`                | above 1 when the light segments are brown with age, so that there was more light than they show                                                                                                            |

The direction of the light can be measured beside the wires: each wire borders one light segment, and its shadow makes that segment darker on one side of the board.

## Turned boards

`--turned` in `train.py` turns 4 in 10 pictures further than 10 degrees: 3 by up to 45, and 1 by any angle. Model 0.3.0 never saw a board turned by more than about 20 degrees, and puts a board that is turned further on the wrong wires. `made_up/turned.py` measures that, and `made_up/choose_steady.py` uses it to choose the round, together with the darts that drop out of sight.

## Other number rings

A model that learns turned boards has to read their numbers. `rings.py` lays made-up number rings over the photos: narrow numbers on tabs, with words and coloured marks beside them. They get the light, softness and grain of the photo, and the playing field stays as it is.

```powershell
python real_boards/rings.py real-rings 3 9901 --without id,id --shine --workers 8   # 3 rings for each photo
python real_boards/scenes.py real2 4500 9902 --backs real-rings-shine --empty 0.3     # then as before: darts in those photos
python real_boards/make.py real2 --backs real-rings-shine --device OPTIX --twin real2p --twin_backs real-rings --twin_empty 0.4
python test_rings.py
```

- **`--shine`:** a second set of the same photos, with pieces of wire that are bent and shine. On an empty board a model can take those for a dart.
- **`--twin`:** the same rendered darts, also in the photos without those wires. So two trainings can be compared without rendering twice.
- **`--without`:** photos with something in front of the board. The ring would be drawn over it.
- **Numbers that don't stand out in the finished photo** are drawn again, because a model can't learn to read them.
- **Photos that are only for testing** never get a ring, and no darts for a training: `test-only.json` in `KNURL_REAL` lists their names and SHA-256.

## Only upright boards, and choosing the round on real boards

A model that learns boards at any angle has to read their numbers, and then it can lose a board with numbers it doesn't know. Without `-Turned` it doesn't need them, but some boards hang turned in their photo. `-UprightBoards` puts those upright while training. The pictures themselves stay as they are.

`divide.py` keeps some boards out of the training: a few to choose the round with, and others that stay out, for a test. It only writes label files, so nothing has to be made again.

```powershell
python real_boards/divide.py real1 real1-train real1-choose --choose board,board --out board,board
made_up/night.ps1 ... -BoardSets real1-train -BoardShare 0.15 -MadeShare 0.30 -UprightBoards -Steady -ChooseAlso real1-choose -ChooseTurns "-10,-5,5,10"
```

**Model 0.4.0** was made this way, from the checkpoint of 0.3.0: `real1` of 28 boards, divided into 20 for the training, 3 to choose the round with and 5 that stayed out, and `night.ps1` with `-BoardShare 0.15 -MadeShare 0.35 -TrainSeed 2 -MaxRounds 80`. The made-up boards are the same as for 0.3.0.

`-ChooseTurns` says how far the boards are turned when the round is chosen. A round that doesn't find a board there does as badly as one that takes the wrong wires.
