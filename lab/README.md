# Lab

Tools to find out what the camera does wrong. They run on your own computer and aren't part of the site or the server.

The first one is the **Failure Explorer**: it compares one or two camera models on photos of which the real score is known, and says for each turn what went wrong. You see which of two models is better and whether that is certain, what goes wrong most, and each wrong turn with its photo, what was thrown and what the models saw.

## Pictures stay outside the repository

- Photos are only read from a folder that isn't in a Git repository. Nothing is written in that folder.
- `src/repository.test.ts` fails as soon as Git follows a picture, a recording, an archive, or what the Lab reads and saves: marks, looks, results, its settings and the list of locked photos. It knows those by what is in them too.
- Some photos are locked, because they still have to judge new models. The Lab doesn't open them, also not through a link or from another folder. A copy is recognised as long as the file itself hasn't changed.
- Which ones those are isn't in the repository. `KNURL_LAB` names a folder outside it with two files: `locked.sha256`, with the SHA-256 of a locked file on each line, and `settings.json`:

  ```json
  { "locked": { "folders": ["name-of-a-locked-folder"], "files": 12 } }
  ```

  `files` is the number of hashes, so a list that was cut off is noticed. Without a complete list the Lab opens no photos at all.

- Results hold what a model saw and what was thrown, but no pictures. Keep them outside the repository as well.

## Running it

```bash
KNURL_LAB=<folder outside the repository> pnpm --filter @knurl/lab start
```

It opens the page, at `http://127.0.0.1:8450/` (`PORT` changes the number). Choose the photos and one or two models, and let each model look at them once. That is best in a browser with WebGPU, such as Chrome.

**To start it with a double-click:** `pnpm --filter @knurl/lab shortcut <that folder>` puts a finished copy in the folder, with a file `Failure Explorer.cmd` (Windows). It doesn't need the repository any more. Run it again after an update.

`settings.json` in that folder also names the photos and the models:

```json
{
  "locked": { "folders": ["name-of-a-locked-folder"], "files": 12 },
  "sets": [
    { "type": "marked", "name": "Evening in May", "folder": "D:/darts/may" },
    { "type": "deepdarts", "name": "DeepDarts, from the front", "folder": "D:/darts/deepdarts", "set": "d1" },
    { "type": "deepdarts", "name": "DeepDarts, from the side", "folder": "D:/darts/deepdarts", "set": "d2" }
  ],
  "models": [{ "name": "0.4.0", "file": "D:/darts/knurl-darts-0.4.0.onnx" }]
}
```

- **A set can also have** a `note`, with what people have to know about those photos, and `known`: what a model should give, such as `{ "0.4.0": { "darts": 30, "extra": 2, "turns": 8 } }`. The page says whether that is still so, which shows when a change in the code moved the figures.
- **Only this computer can open the page.** It only gives out photos and models that are in the settings, by their SHA-256 and not by their name.
- **What a model saw is saved** in `seen`, and each result in `results`, both in the same folder. So a model looks at a photo once, and you can stop and go on later. Nothing in there is replaced. The page can let a model look again, to check that it still sees the same.

## How a turn is judged

- **What the page counts:** the tips that the model saw go through the camera page's own rules (`TurnTracker`), as if a phone looks at an empty board and then a while at the photo. What the page learns from the real empty board, such as where a logo is, isn't in it.
- **The same dart:** a dart that was counted within 20 mm of a thrown one, also in another segment. When all darts of a turn can be right together, they are: two close to a wire can each be measured in the segment of the other. The score is right then, so nobody has to correct it.
- **Older figures for the same photos can be a little lower.** The scripts before this let a weak double tip that doesn't count take a dart away from the tip that does. That gave a missed dart and a false one while the score was right. The Lab only pairs what the page counts.
- **The causes:** the board wasn't found, the tip is hidden (only when a person noted that), the dart was missed, or it was counted in the wrong segment. A dart that nobody threw is counted apart.
- **Doubtful darts:** the notes with a photo can name a second segment that counts as right. The strict figures are there too.
- **The margin** is Wilson's 95% interval. It says how certain a figure is for photos like these, not for other boards.
- **Two models** are compared turn by turn, with an exact sign test on the turns that only one of them has right. Six against none is enough to call it more than chance, five against none isn't.
- **Boards that the models learned from** are a source of their own. Those figures come out too high, so there is no total over everything.

The same photos and model give the same result file, as long as the model sees exactly the same in them. A graphics card and a processor can differ a little, so the result says which one it was. The model is known by the SHA-256 of its file, and the photos by that of all of them together with what was thrown. Results about other photos can't be compared.

A result also says which version of the detector and of the rules made it. Results of different versions can't be compared either: the difference wouldn't only be the model's. After a change in the detector or the ONNX Runtime a model has to look again. A page that was open during an update can't save what it sees: close it and start again. After a change in the rules it doesn't, because the figures are worked out from what it saw.

## Photos that it reads

- **Photos that a person marked:** a folder with `labels.json` and `photos/<id>.jpeg`. See `src/sources/marked-photos.ts`. A note such as "tip hidden" makes that the cause when a model has the dart wrong. It has to say that of the tip: "flight hidden, tip clear" doesn't.
- **The test photos of [DeepDarts](https://dx.doi.org/10.21227/05e7-xs69)** (William McNally, CC BY 4.0), exported with `python make_samples.py --n_d1 2000 --n_d2 150 --out <folder outside the repository>` in `spike/detection`. Many of them show the same turn with one dart more, so they say less than so many separate turns would.
