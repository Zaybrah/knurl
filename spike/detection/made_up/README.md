# Pictures of made-up boards

Model 0.2.0 is trained on DeepDarts and on 6,500 of these, and 0.3.0 and 0.4.0 on 50,000 more (see [below](#worn-cracked-and-empty-boards)). Model 0.4.0 also learned from [photos of real boards](../real_boards). Everything in them is made by these scripts: the boards, the darts, the walls and the light. There are no textures, 3D models or photos from others in them. The letters are drawn with the typefaces that come with Windows, so `gen.py` needs Windows, or other paths in `FONTS`. How 0.5.0 was made, from the pictures to the chosen round, is in [model_0_5_0](../model_0_5_0).

The pictures themselves are not in git. They go to the folder in `KNURL_MADE_UP`, by default `knurl-work/synth` next to the repository.

```powershell
python made_up/gen.py train 450 6500 4242   # boards, walls and scenes
python made_up/gen.py check 40 300 9001     # other names, typefaces and flights, only to choose the round with
python made_up/gen.py train 0 300 77        # loose print, to paste into the DeepDarts photos
blender -b --factory-startup -P made_up/render.py -- train BLENDER_EEVEE 0 6500
blender -b --factory-startup -P made_up/render.py -- check BLENDER_EEVEE 0 300
python made_up/finish.py train
python made_up/finish.py check
python train.py --init <0.1.0 checkpoint> --made <that folder> --size 640 --lr 1e-3 --d2_repeat 6 --epoch_size 6000 --batch 16 --epochs 16 --save_every 50 --thread_loader --out <run>
python made_up/choose.py <run>
```

- With 0 boards, `gen.py` only makes the loose print (`tiles`).
- `render.py` skips what is there already, so it can be stopped and started again. Blender ran at 1 to 2 seconds a picture on an Intel graphics chip, and sometimes reports "Shadow buffer full": then shadows are missing in that picture. `KNURL_SHADOW_POOL` sets the room for shadows in MB (512).
- `finish.py` leaves out the pictures where Blender reported that, and can run while Blender is still busy.
- `choose.py` has the figures of model 0.1.0 on the DeepDarts validation photos in it.

## Worn, cracked and empty boards

`--worn` makes another mix: wide dark cracks, faded and yellowed boards, 30% without darts, more views from the side, and flights that hide their own tip. Without it, `gen.py` makes the same pictures as for 0.2.0.

First two test sets, with names, typefaces and flights that aren't in the training. One is only for choosing the round, the other only for judging the result:

```powershell
foreach ($t in @('choose', 9101), @('judge', 9201)) {
  python made_up/gen.py check 40 300 $t[1] --name $t[0] --worn
  blender -b --factory-startup -P made_up/render.py -- $t[0] BLENDER_EEVEE 0 300
  python made_up/finish.py $t[0] drop
}
```

To compare models that were trained on different PCs, copy `choose` instead of making it again: another video card can draw it a little differently. Keep `judge` on one PC and measure every model there.

Then the whole night, with the number of boards, pictures and rounds as options:

```powershell
made_up/night.ps1 -Work <knurl-work> -Python <python> -Device cuda -Init <0.2.0 checkpoint> -Baseline <0.2.0 .onnx> -Run <run> -Boards 1500 -Pictures 20000 -Seed 6262 -MaxRounds 40 -MinutesPerRound 5
```

**Model 0.3.0** was made with two of these sets, one after the other, from the checkpoint of 0.2.0: `-Name train2 -Boards 1500 -Pictures 20000 -Seed 6262` and `-Name train3 -Boards 2250 -Pictures 30000 -Seed 7272`. The training that became 0.3.0 used both, with `-Also 'train,train2' -TrainSeed 2 -MaxRounds 80`.

- It can be stopped and started again. The end times are fixed at the first start.
- `--fixed_share` in `train.py` keeps the share of made-up pictures at 45% of a round, however many there are.
- `steady.py` counts how often a dart drops out of sight over 24 looks at the same picture, and the false darts beside real ones and on empty boards. It gives the figures for the model alone, and as the camera page counts: without a weak tip beside a surer one.

## False tips on the darts themselves

Most of the false tips of 0.3.0 are on a dart that is really there: the corner of a flight, or the place where the steel point comes out of the barrel. In the training a mistake close to a real tip even counts less than one elsewhere. For made-up pictures those places are known, so there a mistake can count more:

```powershell
python made_up/on_darts.py train train2 train3 --sheet   # works out the places from scenes.json, and draws some to look at
python train.py ... --weigh_darts 4                      # or -WeighDarts 4 for night.ps1, which also runs on_darts.py
```

- A false tip at one of those places counts four times as much as one on an empty part of the board. Within 4 mm of any real tip nothing changes: there it is a tip that is a little off.
- `on_darts.py` needs the `scenes.json` of the pictures, and stops when it doesn't belong to them.
- DeepDarts photos have no such places, because nobody marked them.
- Without `--weigh_darts` the training is the same as before, to the last bit. Whether the weight helps hasn't been measured yet.

## Other number rings

A model that learns boards at any angle has to read the numbers. The boards above always have numbers of the same size in the same place, and then it loses real boards with small numbers and large letters beside them. `--rings` makes others:

```powershell
python made_up/gen.py train 100 2000 8281 --name rings1 --worn --rings mixed   # small on tabs, at the edge, printed, level, coloured
python made_up/gen.py train 60 1200 8291 --name blank1 --worn --rings blank    # numbers that can't be read, or none
python train.py ... --turned --turned_most 45 --straight_sets blank1           # or -Turned -TurnedMost 45 -StraightSets blank1 for night.ps1
```

- Boards without readable numbers never turn more than 10 degrees in the training: further than 18 degrees nobody can say where the 20 is, because the colours repeat every 36 degrees.
- A set can be named more than once in `--made_sets`, to see its pictures more often.
- Without `--rings` the boards are the same as before.

## From the side, with a lamp from the side

`gen.py ... --side` makes pictures as in a real game: the phone 30 to 50 degrees to the left or right of the board, one lamp from the side with long shadows, half of the time dark darts, often with a gold point, and darts close together. 1 in 8 of the pictures with darts is as dark and noisy as in a badly lit room. Without the option the pictures are the same as before.

`KNURL_KEEP_GB` says how much disk space `render.py` and `real_boards/make.py` leave free. Without it that is 30 and 20 GB.

`gen.py ... --grey` makes boards that lay outside for years: grey instead of black, also around the double ring, with pale rings that are gone in places, on grass, leaves or gravel. A set of those, with `choose_steady.py --each`, keeps out a round that no longer finds such boards.
