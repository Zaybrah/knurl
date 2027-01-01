# How model 0.5.0 was made

Everything to make [model 0.5.0](https://github.com/Zaybrah/knurl/releases/tag/model-v0.5.0) again: from the pictures to the 8 rounds that were measured, and how one was chosen. What the model can and can't do is in its model card.

**You can repeat the pictures' recipes exactly. The training itself you can't repeat to the last bit,** and one file that you need isn't published. See [what you can't repeat](#what-you-cant-repeat) first.

## What you need

- **Windows with PowerShell 7,** because `gen.py` draws letters with the typefaces of Windows. An NVIDIA card with 16 GB, about 100 GB of disk, and Blender 5.3.1.
- **Python 3.12.10** with the packages in `requirements-train.txt`. To choose the round on a PC without a card: `requirements-choose.txt`. How to install them is below.
- **DeepDarts** ([IEEE DataPort](https://dx.doi.org/10.21227/05e7-xs69)): `labels.pkl` and its cropped photos, in `data` and `data/cropped_images/800`. **The folder `data` has to be inside the work folder** (`$w` below): the training looks for it there.
- **103 photos of real boards.** They aren't in this repository. [photos.csv](https://github.com/Zaybrah/knurl/releases/download/model-v0.5.0/photos.csv) has the address of the 100 that the model learned from. The other 3, only for choosing the round, have their address in `photos/backs.json`: `striker-wall`, `striker-carpet` and `black-bull`.
- **The checkpoint of model 0.4.0,** `ep79.pt`.

```powershell
$w = '<work folder>'; $py = "$w\.venv\Scripts\python.exe"; $blender = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'; $m = 'model_0_5_0'
$env:KNURL_MADE_UP = "$w\synth"; $env:KNURL_REAL = "$w\real"; $env:KNURL_DATA = "$w\data"; cd spike\detection
py -3.12 -m venv "$w\.venv"; & $py -m pip install -r $m/requirements-train.txt
```

## 1. Made-up boards

```powershell
& $py made_up/gen.py train 0 300 77                                        # loose print for the DeepDarts photos
$sets = @('train', 'train 450 6500 4242', '', 6500), @('train2', 'train 1500 20000 6262', '--worn', 20000), @('train3', 'train 2250 30000 7272', '--worn', 30000), @('grey1', 'train 75 3000 9991', '--worn --grey', 3000)
$sets += 1..5 | % { , @("side$_", "train 120 4000 $(9930 + $_)", '--side', 4000); , @("wside$_", "train 120 4000 $(9980 + $_)", '--worn --side', 4000) }
$sets += @('choose', 'check 40 300 9101', '--worn', 300), @('side-choose', 'check 20 240 9951', '--side', 240), @('grey-choose', 'check 24 240 9971', '--worn --grey', 240)   # only to choose the round
foreach ($s in $sets) { & $py made_up/gen.py @(-split $s[1]) --name $s[0] @(($s[2] -split ' ') -ne ''); if ($LASTEXITCODE) { throw "gen.py stopped at $($s[0])" } }

# Close darts: three pictures with two darts 5 to 11 mm apart for every one with only the first dart.
& $py made_up/gen.py train 60 1800 10101 --name pairs1;        & $py $m/train_pairs.py made pairs1 1800 10101
& $py made_up/gen.py train 60 1800 10102 --name pairs2 --worn; & $py $m/train_pairs.py made pairs2 1800 10102
& $py made_up/gen.py check 30 480 10011 --name pairs-made;     & $py $m/make_pairs.py 480 10011          # only to choose the round
$sets += @('pairs1', '', '', 2400), @('pairs2', '', '', 2400), @('pairs-made', '', '', 960)

foreach ($s in $sets) { & $blender -b --factory-startup -P made_up/render.py -- $s[0] BLENDER_EEVEE 0 $s[3]; & $py made_up/finish.py $s[0] drop }
```

## 2. Real boards with made-up darts

```powershell
& $py $m/photos.py '<folder with the downloaded photos>'                   # finds them by their SHA-256, and cuts some of them
& $py real_boards/scenes.py real1 6000 8181
& $py real_boards/scenes.py real3 1500 9921 --backs backs-h6
& $py $m/train_pairs.py real pairsr 600 10103
& $py real_boards/make.py real1 --device OPTIX --inside
& $py real_boards/make.py real3 --device OPTIX --inside --backs backs-h6
& $py real_boards/make.py pairsr --device OPTIX --inside --backs backs-pairs
# 3 boards only choose the round. 5 others go out here, because they are in real3.
& $py real_boards/divide.py real1 real1-train real1-choose --choose 'striker-wall,striker-carpet,black-bull' --out 'eclipse-pro,railway-unicorn,la-salle,kettle,velp-7'
```

**`--inside` repeats a mistake, and it has to stay here:** it also draws the part of each point that is inside the board, so these darts run on a few mm past their mark, and 0.5.0 learned from them like that. Leave it out for a new model.

## 3. The training

It starts from 0.4.0 and takes 80 rounds of 7,936 pictures. `run.json` has the sets and their shares. A set that is named more than once comes up more often. On our RTX 4080 it took under 4 hours. The three times below are clock times: change them when you don't start in the evening.

```powershell
& $py $m/guard_sets.py $m/run.json "$w\expect.json"                        # stops when a set isn't what it should be
$r = Get-Content -Raw $m/run.json | ConvertFrom-Json
& made_up/night.ps1 -Work $w -Python $py -Device cuda -Workers 6 -Init '<ep79.pt of 0.4.0>' -Run "$w\runs\s" `
  -Name train3 -Boards 2250 -Pictures 30000 -Seed 7272 -MinPictures 10000 -TrainSeed 2 -GradCheckpoint `
  -Also $r.Also -EpochSize $r.EpochSize -MadeShare $r.MadeShare -BoardShare $r.BoardShare -BoardSets $r.BoardSets -UprightBoards `
  -Steady -NoChoose -ChooseAlso $r.ChooseAlso -RenderUntil '07:30' -TrainUntil '07:30' -KillAt '07:39' -MaxRounds 80 -MinutesPerRound 2.75
```

| One round                         | Pictures |
| --------------------------------- | -------- |
| DeepDarts                         | 2,924    |
| Made-up boards                    | 3,225    |
| Made-up boards, close darts       | 432      |
| 26 real boards with made-up darts | 1,210    |
| The same, close darts             | 145      |

**The log has to say** `made-up 203000 x 1`, `real boards 7481` and `steps/epoch=496`. With us `real1-train` has 5,195 pictures and `real3` 1,486, because Blender couldn't make a few.

## 4. The 8 rounds, and choosing one

**An extra dart counts twice,** in both steps. `choose_steady.py` and the list in `night.log` count it once, so they aren't used for this model.

```powershell
& $py $m/choose_s.py list "$w\runs\s"                                      # the 8 rounds. With us: 62, 70, 71, 72, 74, 75, 76 and 77
New-Item -ItemType Directory "$w\runs\s\choose", "$w\pairs" -Force | Out-Null
foreach ($n in '<the 8 numbers>') {
  $f = "$w\runs\s\choose\ep$n"; & $py export_onnx.py --ckpt "$w\runs\s\ep$n.pt" --out "$f.onnx"
  foreach ($s in 'choose', 'real1-choose', 'side-choose', 'grey-choose') {
    $g = if ($s -eq 'choose') { $f } else { "$f.$s" }
    & $py made_up/turned.py $s "$f.onnx" --turns=-10,-5,5,10 --out "$g.turned.json"; & $py made_up/steady.py $s "$f.onnx" --pictures 1000 --out "$g.steady.json"
  }
  & $py $m/measure_pairs.py "$f.onnx" "$w\pairs\ep$n.json" --sets made,deepdarts
}
New-Item -ItemType Directory "$w\pairs-040" -Force | Out-Null; & $py $m/measure_pairs.py '<knurl-darts-0.4.0.onnx>' "$w\pairs-040\040.json" --sets made,deepdarts
& $py $m/choose_s.py "$w\runs\s" "$w\pairs" "$w\pairs-040"
```

**The rules were fixed before the training:**

1. A round is out when it loses more than 1% of the boards on `choose`, `real1-choose` or `side-choose`, or more than 114 of 960 on `grey-choose`.
2. It is out when it misses more close darts than 0.4.0, or sees more false points on those pictures.
3. Of the rest: the most darts right, minus **twice** the extra ones, minus those that drop out of sight, over the four sets.

With us none was out, and round 70 had the most: 1,538 right, 122 extra and 174 dropped out, so 1,120. The others had 1,080 to 1,110.

## Checksums

SHA-256 of the recipes. When yours is the same, the scenes are the same. **Yes** means that we made it again with only these files and got the checksum of what was used. **Nothing to compare it with** is what these files give on our PC now, without the checksum of then beside it. `side1` to `side5` and `wside1` to `wside5` aren't in the table: we haven't compared those.

| Recipe (`scenes.json`) | SHA-256                                                            | Made again                 |
| ---------------------- | ------------------------------------------------------------------ | -------------------------- |
| `real1`                | `bebd8111ac0dd78411b48b085c43a5c3875a8f2b3c7f3d47e3d28bf34c1a6430` | yes                        |
| `pairsr`               | `d34736940f2439237d3901f436ba3c900ce7c074cdbe3b649db7a5acbdb355a6` | yes                        |
| `pairs1`               | `807c23d04d86a895e565fe2f805bba9f93bac5b181f066d5dcd354fb1375414b` | yes                        |
| `pairs2`               | `7e78da3596b69f6f1f97ddf6957a55b23841576e89af9c45e6ec10df065cf879` | yes                        |
| `pairs-made`           | `26be728b1c36159e33118a7b13bcc48e66f08a52cd2d2191b5f40fedb53b7eb6` | yes                        |
| `choose`               | `8632f34b1b38f4179c1e8945dc1b2f669f60dbb49796ff4c3b297dfee966f8ba` | yes                        |
| `grey-choose`          | `f02045a806c5fd6b702f41056296634531baea846c81bdc13f40622604382a57` | yes                        |
| `train`                | `3d4f63e507dcc8eaa2850fa8a40a5bed64474b8d773353cb70a5018f5ff7173d` | yes                        |
| `train2`               | `b2703f80a9c3fad8b5e10cd35fdde52464f02848a5452db31cefafc02e30486f` | no                         |
| `train3`               | `b51e8627ea63bc527ba63157f9759fa11fd81b907d1c84471720b5ba17d01d91` | no                         |
| `real3`                | `e7b5e8d7a2eef9e143341a5bef2da020a2c7d6760ce3afb7e98f4de6c445f41c` | nothing to compare it with |
| `side-choose`          | `65411838ea7b45f0fcad1dbffef886cdc2f92b01211d7ee0bda0de99fb1c470f` | nothing to compare it with |
| `grey1`                | `7e21edab1c39c7143db553f388598f2d3d9f9db49f698c57167e854f7ae9b215` | nothing to compare it with |

`labels.pkl` of DeepDarts: `1bbde9f5cbfa1d623884c86210154867f99d3589309cc062476884952ac4c935`. The checkpoint of 0.4.0: `687004cfccb7dfc1185a124a68fbf0471c11c28c7c9145c9cc5814fb0df9fb9e`.

| Our 8 rounds | Checkpoint                                                         | `.onnx`                                                            |
| ------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 62           | `7ad42e2a7da7b9bc07177684f3fc4444a10af20e3edcb8e721442ab64a3e4943` | `474e32dc85cdc28ea125bbd77f118350e80f23f3f6e0a61e2346b0b27a969c49` |
| 70           | `b56f9211351e8aa8fbda9c061feef9b627e9957fba8d840763cd69a99d431426` | `153482f73060844b5c38f2a863914d75a46c7541d494e01179569c8dbec49327` |
| 71           | `aba2de878f61175c00a9ff8b75c5b0462c1e7e2991156e49258b9b25973013dc` | `460dfffb5ed6f153600bd5764bcc47ce34bc7ff76acdfbe0672389f158b2e7c4` |
| 72           | `b8587aded317cafdc2f621415b169eb60042a5fb5a4b0170a72c48e5b92120ad` | `3a421946a56e7f4d8d4110c101c43775d8f1a894d9ea2face4121e948a51f6af` |
| 74           | `022f4b69cffe9e1bc4b2dfab01c8a64f87d9b837177ce81ca2aabdbd14261010` | `cce8caae16edb941e84c35b95c2afebc41d10cf5c0a6c89a298262e5e0eae5cd` |
| 75           | `7d90a5bb9272ceec4d485538eb054d5e41cbbd869d6ae835e99aac274a3a70ed` | `67103787eef44b0555e9b82b7854f43f8cfea32723a160282b1ba3c54436b7f4` |
| 76           | `4d76affbe3a38c7fd2c6892cda0269d6ac23aa78c06e440dd6623f6f4a09b589` | `7f24ed935ea9a76a4b8a8e2c846003b7527417019eb1ddfc36f186752cda1298` |
| 77           | `1dce4036cff022fe44bd1e61374e3bc96cae44ca1a5687636d1e4f1ead84731e` | `a4e2ba41150e0278b0a8e7025266e4e6aa01c752ce02fc81dbbc8a4e9306d501` |

**Round 70 is model 0.5.0.** Its `.onnx` is the file of the release.

## What you can't repeat

- **The start, without us.** The training starts from the checkpoint of 0.4.0. Only its `.onnx` is published, and that can't be trained further.
- **The same weights.** The training runs in threads on a video card, so a second run gives slightly different numbers, also on the same PC. Expect a model that is about as good, and other rounds in the 8.
- **The same pixels.** Blender draws a little differently on another card. That's why the recipes have checksums, and the pictures don't.
- **The photos, if one disappears from its site.** We can't pass on the whole collection in this repository.
- **The tests that judged it.** Those photos aren't here, and they didn't help to make or choose the model. `photos/test-only.json` has the SHA-256 of 63 photos that the scripts refuse to train on.

**What we repeated ourselves:** the rebuilt photos, the recipes marked with yes, and the choice from our own measurements. We didn't repeat the pictures or the training.

## The files

| File                                   | What it is                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `photos.py`, `photos/`                 | the photos as we used them: which one, the square that was cut from it, and the points that we measured on it |
| `train_pairs.py`, `make_pairs.py`      | close darts: to train on, and to choose with                                                                  |
| `guard_sets.py`                        | what is in every set, just before the training                                                                |
| `measure_pairs.py`, `compare_pairs.py` | close darts: what a model sees, and what the camera page would count                                          |
| `choose_s.py`                          | the rules for choosing                                                                                        |

The `choose_s.py` that chose the model has SHA-256 `902c51c2a312fa2e11661330519ec712e67ed8499ca7a92e8cb3aa5757c868cb`. This one has other paths and no comparison with a trial model of ours. It has the same rules, and gives the same figures and the same choice.

The points on the photos are the ones that 0.5.0 learned from. We checked them afterwards: of 351 board points that could be measured, 78 were more than 1 mm off, and the largest error was 3.4 mm. To repeat 0.5.0, leave them as they are.

The points on the 84 photos by Ercan Akyürek come from [DartScribe](https://huggingface.co/datasets/geforcefan/dartscribe/tree/5d34cb7ee64501d13192faa24b49db791c3f5ac5), so `photos/backs.json` is under CC BY-SA 4.0.
