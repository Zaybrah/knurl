# Lab

Tools to find out what the camera does wrong. They run on your own computer and aren't part of the site or the server.

The first one is the **Failure Explorer**: it compares one or two camera models on photos of which the real score is known, and says for each turn what went wrong. There is no page yet. So far this is the part that reads the photos, judges the turns and compares two models.

## Pictures stay outside the repository

- Photos are only read from a folder that isn't in a Git repository. Nothing is written in that folder.
- `src/repository.test.ts` fails as soon as Git follows a picture, a recording or an archive.
- Some photos are locked, because they still have to judge new models. The Lab doesn't open them, also not through a link or from another folder. A copy is recognised as long as the file itself hasn't changed.
- Which ones those are isn't in the repository. `KNURL_LAB` names a folder outside it with two files: `locked.sha256`, with the SHA-256 of a locked file on each line, and `settings.json`:

  ```json
  { "locked": { "folders": ["name-of-a-locked-folder"], "files": 12 } }
  ```

  `files` is the number of hashes, so a list that was cut off is noticed. Without a complete list the Lab opens no photos at all.

- Results hold what a model saw and what was thrown, but no pictures. Keep them outside the repository as well.

## How a turn is judged

- **What the page counts:** the tips that the model saw go through the camera page's own rules (`TurnTracker`), as if a phone looks at an empty board and then a while at the photo. What the page learns from the real empty board, such as where a logo is, isn't in it.
- **The same dart:** a dart that was counted within 20 mm of a thrown one, also in another segment.
- **The causes:** the board wasn't found, the tip is hidden (only when a person noted that), the dart was missed, or it was counted in the wrong segment. A dart that nobody threw is counted apart.
- **Doubtful darts:** the notes with a photo can name a second segment that counts as right. The strict figures are there too.
- **The margin** is Wilson's 95% interval. It says how certain a figure is for photos like these, not for other boards.
- **Two models** are compared turn by turn, with an exact sign test on the turns that only one of them has right. Six against none is enough to call it more than chance, five against none isn't.
- **Boards that the models learned from** are a source of their own. Those figures come out too high, so there is no total over everything.

The same photos and model give the same result file. The model is known by the SHA-256 of its file, and the photos by that of all of them together with what was thrown. Results about other photos can't be compared.

## Photos that it reads

- **Photos that a person marked:** a folder with `labels.json` and `photos/<id>.jpeg`. See `src/sources/marked-photos.ts`.
- **The test photos of [DeepDarts](https://dx.doi.org/10.21227/05e7-xs69)** (William McNally, CC BY 4.0), exported with `python make_samples.py --n_d1 2000 --n_d2 150 --out <folder outside the repository>` in `spike/detection`.
