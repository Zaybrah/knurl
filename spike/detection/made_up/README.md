# Pictures of made-up boards

Model 0.2.0 is trained on DeepDarts and on 6,500 of these. Everything in them is made by these scripts: the boards, the darts, the walls and the light. There are no textures, 3D models or photos from others in them. The letters are drawn with the typefaces that come with Windows, so `gen.py` needs Windows, or other paths in `FONTS`.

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
- `render.py` skips what is there already, so it can be stopped and started again. Blender ran at 1 to 2 seconds a picture on an Intel graphics chip, and sometimes reports "Shadow buffer full": then shadows are missing in that picture.
- `choose.py` has the figures of model 0.1.0 on the DeepDarts validation photos in it.
