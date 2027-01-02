# Self-hosting Knurl

Knurl runs as one container: the web app, the API and the WebSocket hub on port 8080, with its SQLite database in `/data`.

## Quick start

```sh
git clone https://github.com/Zaybrah/knurl.git
cd knurl
docker compose up -d
```

Open `http://<this machine>:8080` on the TV or laptop and press **Create room**. Scan the QR code with your phone to join as remote or scoreboard. Data survives restarts in the `knurl-data` volume.

Without Compose:

```sh
docker build -t knurl .
docker run -d --name knurl -p 8080:8080 -e TRUST_PROXY=false -v knurl-data:/data knurl
```

## Configuration

The image sets `PORT=8080`, `HOST=0.0.0.0`, `DATABASE_PATH=/data/knurl.db` and `PUBLIC_DIR=/app/public`. The other variables (`TRUST_PROXY`, `LOG_LEVEL`, `ROOM_TTL_DAYS`, `ROOMS_PER_MINUTE`, `READS_PER_MINUTE`) are listed in the [README](../README.md#running-the-server). The container runs as the unprivileged `node` user and has a health check against `GET /healthz`.

`TRUST_PROXY` tells Knurl how many reverse proxies sit in front of it. Behind one proxy (Caddy, Traefik, nginx, Dokploy), the right value is `1`, the server default. Knurl then takes the client address that proxy appended to `X-Forwarded-For`, and ignores anything the client wrote there itself. When Knurl is reachable directly, use `false`: the plain `docker compose up` setup and the `docker run` command above do this, and the HTTPS override switches it to `1` while it stops publishing port 8080, so Caddy is the only way in.

## HTTPS, and why the camera needs it

Browsers only allow camera access on a **secure context**: a page served over HTTPS, or from `localhost`. The scoreboard and the remote work fine over plain HTTP on your home network. Only the **camera** role needs HTTPS. Pick one of these options:

### 1. The bundled Caddy proxy with a private certificate (home network, no domain)

```sh
KNURL_HOST=192.168.1.20 docker compose -f docker-compose.yml -f docker-compose.https.yml up -d
```

Use the address your phones use to reach this machine (a LAN IP address or a local name such as `knurl.lan`). Caddy creates its own certificate authority. Each phone has to trust it once:

1. Copy the root certificate out of the container:
   `docker compose -f docker-compose.yml -f docker-compose.https.yml cp caddy:/data/caddy/pki/authorities/local/root.crt ./knurl-root.crt`
2. Send `knurl-root.crt` to the phone and install it.
   - **iPhone:** open the file, install the profile in Settings, then turn it on under Settings › General › About › Certificate Trust Settings.
   - **Android:** Settings › Security › Encryption & credentials › Install a certificate › CA certificate.
3. Open `https://192.168.1.20`.

### 2. A real domain with Let's Encrypt

If the machine is reachable from the internet on ports 80 and 443 with a DNS name:

```sh
KNURL_HOST=darts.example.com KNURL_TLS=you@example.com docker compose -f docker-compose.yml -f docker-compose.https.yml up -d
```

Caddy fetches and renews a public certificate, so phones need no setup.

### 3. A tunnel or an existing reverse proxy

A tunnel such as Tailscale (`tailscale serve 8080`) or Cloudflare Tunnel gives you an HTTPS address without opening ports. So does an existing reverse proxy (Traefik, nginx, Dokploy, Coolify) in front of port 8080. Proxy WebSockets on `/ws` too, and set `TRUST_PROXY=1` (one proxy).

## Camera model (experimental)

The camera role can score darts automatically with the Knurl detection model. The model isn't in git, and only in the image if you ask for it: until a server has the file, the camera page offers only tapping, and says that the camera can't count on this server.

**Don't expect too much of it yet.** On 27 photos of the one real board we have tried with real darts, which it wasn't trained on, the current model got 61 of 74 darts right. It also saw 4 darts that weren't there, and made a mistake in 13 of the 26 turns. The model before it got 60, 7 and 12. Those photos were taken by hand from close by. On pictures that a phone on a stand saved in two games at that board, it got 263 of 282 darts right and saw 20 that weren't there, where the model before it got 257 and 34. On photos of 14 other real boards, with made-up darts, it got 702 of 970 right. On its test photos it gets 96% right, but those are of boards it was trained on. So players have to check every turn. Tapping always works, with or without the model. It can count darts that aren't there, most of all on a worn board. Tap in the darts there if it keeps doing that.

**There are two files, and a server needs both.** The first model finds the board and counts the darts. The second one only checks which number is the 20: when the phone leans, the first one can take another number for it, and then every dart is wrong. **With only the first file, the camera page asks people which number is the 20 at every start and each time the phone has moved.** It never counts without that answer. [Decision 0009](decisions/0009-second-model-for-the-20.md) says why.

The files are named after their versions in [`packages/detector-onnx/model.json`](../packages/detector-onnx/model.json) (for example `knurl-darts-0.5.0.onnx`) and [`check-20.json`](../packages/detector-onnx/check-20.json) (`knurl-check-20-0.1.0.onnx`), and are served from `/models/`. Once the first one is there, a phone that opens the camera page is asked once who counts the darts: **Tap in the darts myself**, or **Try the camera**. The choice is remembered per phone, and can be changed there later. The camera page needs HTTPS (see above).

**Their licence differs from the code's.** Both models are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and counting models up to 0.3.0 under Apache-2.0. The home page links to [their credits](model-credits.md); keep that link, or name the makers yourself, if you change the page.

- **Build it into the image** with the `KNURL_CAMERA_MODEL` build argument, which is off by default:
  `KNURL_CAMERA_MODEL=true docker compose up -d --build`, or `docker build --build-arg KNURL_CAMERA_MODEL=true -t knurl .`
  The build downloads both models from their GitHub releases (about 25 MB together, which the image grows by) and fails if a download fails or a file's SHA-256 is wrong. With Compose, put `KNURL_CAMERA_MODEL=true` in a `.env` file next to `docker-compose.yml`, so later updates keep the models.
- **With an image that doesn't have them**, mount both files read-only into the public folder:
  `docker run ... -v ./knurl-darts-0.5.0.onnx:/app/public/models/knurl-darts-0.5.0.onnx:ro -v ./knurl-check-20-0.1.0.onnx:/app/public/models/knurl-check-20-0.1.0.onnx:ro knurl`
  They are in the releases [model-v0.5.0](https://github.com/Zaybrah/knurl/releases/tag/model-v0.5.0) and [check-20-v0.1.0](https://github.com/Zaybrah/knurl/releases/tag/check-20-v0.1.0). A file copied into `/app/public/models/` of a running container works too, without a restart.
- **Without Docker**, before building the web app, fetch them into `apps/web/public/models`. The script checks each file's SHA-256 and fails on a mismatch:
  `pnpm --filter @knurl/detector-onnx fetch-model --out apps/web/public/models` (or `--from <file> --from <file>` for files you already have).

Phones download ONNX Runtime and the models only when they first use the camera model: about 31 MB together. ONNX Runtime comes from `/ort/<its version>/`, compressed to about 5 MB for browsers that accept Brotli (all of them over HTTPS), and browsers keep it until ONNX Runtime itself is updated, so a Knurl update doesn't download it again. The models are about 12.5 MB each. Not every browser keeps such files, so the app keeps them itself in the browser's storage: a phone downloads each of them once, until there is a new version of one. Then it downloads that one and deletes the old one. When it can't download the new one, it goes on with the old one, and tries again the next time the camera page opens. That takes 25 MB on the phone. A browser that doesn't keep ONNX Runtime either, such as Safari, needs 15 to 29 MB more for each build of it that the phone has used: about 87 MB in all with the three of them. A browser that is short of space can delete them, and then they are downloaded again.

**The second model is only in a phone's memory during a check:** when the camera starts, and after the phone has moved. When a browser closes the page during that, for example because the phone runs out of memory, the check is off on that phone from then on, and the page asks people instead. Under Camera settings they can try it again.

**After an update of Knurl with a new model,** the file has another name. With the build argument the new image has it. If you mount or copy the files yourself, add the new one. Without the counting model the camera page offers only tapping, and without the check of the 20 it asks each time. **To go back to the model before,** go back to the Knurl version before it: each version of Knurl uses its own model. If you build Knurl yourself, you can also put only `packages/detector-onnx/model.json` back.

**A model that is only a trial** can be in the folder `models` beside the database, `/data/models` in the container. The server only takes files from there that are called `knurl-darts-0.0.<number>.onnx`, and none of the normal models. **This version of Knurl has no trial,** so it uses none of them, and a phone that tried one before goes back to the normal model by itself. In a version that has one, `/training` lets you make a link that asks one phone to try it for a week, for as long as the file is there. Every other phone uses the normal model.

**When the camera page closes by itself on a phone,** the phone is probably short of memory. When that happens twice in a row soon after opening, the page works without the phone's graphics chip for the next 12 hours. That can be slower. It says so under Camera settings, with a button to try full speed again. [Decision 0010](decisions/0010-builds-of-onnx-runtime.md) says why. To try another build of ONNX Runtime on one page, put `?runtime=jspi`, `?runtime=asyncify` or `?runtime=plain` (without the graphics chip) behind its address, such as `/r/K7QP2M/camera?runtime=plain`.

To find out why the camera scored a dart wrong, record a [camera log](camera-log.md) on the phone. It is off by default, holds no pictures and stays on the phone, except on a phone that you turned on for [training pictures and camera logs](#training-pictures).

### Two or more phones

Several phones can watch the same board, and each dart counts once. A second phone can see a dart that another dart hides from the first one.

**Nobody has tried this with two real phones on one board yet.** We have only tested it with simulated cameras. So we don't know how much a second phone helps, or where the two work best. It doesn't make the model itself better: check every turn, as with one phone.

**To set it up:**

1. Put the phones in different places, for example one a little to the left of the board and one a little to the right. Not too far to the side: our test photos were taken at up to about 25 degrees from straight on. On the first real evening, one phone stood at about 41 degrees, and that worked: it got about 8 of 10 darts right. The camera page says so when the angle is very steep. If the light comes from one side, a phone on that side probably counts better.
2. Open the same room on both, choose **Camera**, and then **Try the camera**.
3. Aim each phone until it says "Board found" and the drawn lines lie on the real wires.
4. Take all darts out of the board, and start a game on the TV or a remote.
5. Keep a remote at hand, to correct what is wrong. What a person taps or corrects always goes before what a camera saw.

If one phone stops or loses the board, the others go on.

**What you see during a game:**

| Where                        | Text                                                                                 | What it means                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TV, at the top               | "2 cameras"                                                                          | Two phones count darts by themselves. Phones on which people tap aren't in this number                                                                                                                                                                                                                                   |
|                              | "1 of 2 cameras can't see the board"                                                 | It has been so for 10 seconds, or that phone has an error. The other one goes on                                                                                                                                                                                                                                         |
|                              | "No camera sees the board"                                                           | Nothing is counted: look at the phones, or tap the darts in                                                                                                                                                                                                                                                              |
|                              | "Check the camera phone"                                                             | A phone isn't sure which number is the 20, so it doesn't count. Or it lost your board and found one somewhere else. Press the red status on it and answer the question                                                                                                                                                   |
|                              | "Tap the rest, then press Next", or "Finish this turn on the phone" without a remote | The phone moved, or its page was opened again, while there were darts in the score. It counts nothing more in this turn and doesn't end it. From the next turn on it counts again                                                                                                                                        |
| TV and camera pages          | "Check the darts first"                                                              | The cameras saw a fourth dart, so one of the three is probably wrong. Look before you take them out                                                                                                                                                                                                                      |
| TV and camera page           | "Dart missing? Tap it in" on the TV, "Dart missing?" on the phone                    | Nobody could see the board for a while, and then there was a new dart. Or somebody pressed Next with the darts still in the board, and the next dart was close to one that had just come out. The camera doesn't know whose it is, so it left it out. Is it not in the score? Then tap it in. The next darts count again |
| Remote                       | "The cameras saw a 4th dart. Tap a wrong one to fix it."                             | The same. Tap the wrong dart, and then tap what it really was. After the turn it says whose darts they are, "Ann's darts: the cameras saw a 4th.", until the next player's first dart                                                                                                                                    |
| Camera page                  | "Not counting yet. Another camera counts."                                           | This phone moved, or its page was opened in the middle of a turn. Don't tap the darts: the other phone counts them                                                                                                                                                                                                       |
| Camera settings on the phone | "Another camera counts too. Each dart counts once."                                  | Nothing to do                                                                                                                                                                                                                                                                                                            |

**What can look odd, but is meant to be so:**

- A dart next to a wire can change in the first 2 seconds, for example from T20 to T1, when the second phone sees it on the other side. A game that seemed won can go on because of that, or the other way around. The caller on the TV waits a second for it.
- If the darts come out before the third one was thrown, the turn can wait up to 5 seconds, when the other phone still sees them. **Next player** on a remote always works at once.

**What the tests say, and what they don't:** in simulated games, two cameras got more turns completely right than one. Those cameras made the mistakes that the first model, 0.1.0, made on its own test photos, and we assumed that two phones don't make the same mistakes. So we can't say how many turns come out right with two phones and the current model. With one phone, it made a mistake in about half of the turns, on photos of the one real board we have tried.

If you try it, a [camera log](camera-log.md) on both phones shows afterwards what each of them saw. For your own cameras, see [several cameras](protocol.md#several-cameras-view) in the protocol.

## Backups

Everything lives in `/data/knurl.db` (plus its `-wal` file while running). To take a consistent backup while Knurl runs, use Node's built-in SQLite backup inside the container, then copy the file out:

```sh
docker compose exec knurl node -e "const s=require('node:sqlite');s.backup(new s.DatabaseSync('/data/knurl.db'),'/data/backup.db').then(()=>console.log('saved /data/backup.db'))"
docker compose cp knurl:/data/backup.db ./knurl-backup.db
```

Or stop the container and copy the volume.

## The camera on the TV

A camera phone can show live video of the board on the TV, beside the score. Nobody sees it until someone turns on **Show on the TV** under Camera settings on that phone.

- **What you need:** a phone that counts with the [camera model](#camera-model-experimental), and the scoreboard open on a laptop, a PC or a TV whose browser can show live video. A TV that can't keeps the statistics, and the phone says so.
- **The phone and the screen have to reach each other directly,** for example on the same Wi-Fi, or through a VPN that connects two homes. The video goes straight from the phone to that one screen, never through your server or anyone else's. The server only passes on how the two find each other, and keeps nothing of it. Over mobile data, on a guest network or on a second router it usually doesn't work.
- **Nothing to open or set up.** There is no STUN or TURN server, and no port to forward.
- **In X01 and practice games with up to 4 players, and in Cricket with 1 or 2.** The other games need the whole screen.
- **Counting goes first.** On a slower phone the video can take some of the camera's looks at the board: about 14% in our measurement with a processor twice as slow. Below 3 looks a second the video stops by itself for that game.
- **To leave it out,** set `CAMERA_ON_TV=false` and restart. The switch is then gone from every phone.

**Tried so far:** simulated phones and screens in one browser, and the connection itself from one iPhone to Firefox on a Windows PC. Not yet: Android, the browser of a TV, and a whole evening. [What Knurl keeps](privacy.md#the-camera-on-the-tv) is on the privacy page.

## Playing from two homes

Two homes can play one match, each at its own board. This is new and off by default. Set `TWO_HOMES=on` and restart to try it. "Play from two homes" then stands beside "Past games", between games.

- **Both homes use the same Knurl server,** so the other home has to be able to reach it, over HTTPS.
- **`TRUST_PROXY` has to be right.** After a no, a network address has to wait before it can ask to join again, and after three it can't ask any more in that match. Behind one proxy that is `1`. **With a second proxy or a CDN in front of it, set `2`.** Otherwise Knurl sees the same address for everybody, and a no for one device is a no for all.
- **Phones on one mobile network can share an address.** So a no can also stop somebody else there from asking. The QR code on the TV at the board always works.
- **To switch it off,** remove `TWO_HOMES` and restart. Games that were played this way stay in the first home's past games.

## Training pictures

To train the camera model on your own board, phones that you choose can save pictures of the board during a game. It is off, and doesn't exist on your server, until you set a private code:

1. Make a code: `openssl rand -base64 18`. Set it as `TRAINING_CODE` and restart. Knurl refuses to start with fewer than 20 characters.
2. Open `/training` on your server and enter the code. Nothing links to this page, and the code is asked for again after a reload.
3. Open the same page on a phone and turn it on. Its camera page then has a switch, "Save pictures and camera log", under Camera settings. It makes pictures and a [camera log](camera-log.md) only during a game, while the camera model scores or watches (see [test evenings](#test-evenings)). A phone that was on before the log went along asks once whether that is fine.
4. **For someone else's phone,** make a link on the page under "Turn on another phone". It works for one phone and for 48 hours, and your code isn't needed there. That person reads what is saved, says yes, and can stop or delete everything of that phone at `/training/phone`. Without a clear yes to training you may only use it for testing: the download keeps it apart in "test-only".
5. On the page you also see, download and delete the pictures and logs, and say per phone or evening that it is only for testing.

**Tell everyone you play with:** people can get in a picture. While a phone saves them, its camera page says "Saving pictures", and the server tells the TV to say "Camera saves pictures". It can't check that the TV really shows it. **Reload the TV page once before the first game:** a page that was opened before the update to this version doesn't show that. [Privacy](privacy.md#training-pictures-and-camera-logs) has the details.

- **Where they are:** in `/data/training`, beside the database. An update keeps them.
- **There is no backup of them.** The backup above copies only `knurl.db`. **Deleting the volume deletes the pictures too,** also when a cleanup of "unused" volumes in Docker, Dokploy or Portainer does it while the container isn't running. So download each evening at `/training`; the list shows which evenings you haven't downloaded yet, or that changed since.
- **How much room:** at most `TRAINING_MAX_MB` (2,000). Saving also stops when the disk gets too full (`TRAINING_MIN_FREE_GB`). Knurl never deletes a picture of these phones by itself. Scoring always goes on.
- **Look at every picture of an empty board before you train on it,** and leave out those with a dart in them. The phone takes the board for empty because the model sees no darts, so a dart that it misses can still be there. In a simulation that was so in 1 to 3% of those from the first turn of a game. In the download they have `"why": "empty"` in `pictures.jsonl`, and "empty" in their name.
- **To turn all of these phones off,** change the code. To stop altogether, remove it; the pictures stay in the folder until you delete them.

### Ask everybody

`TRAINING_ASK=true`, off by default. The camera page then asks each phone whether its pictures may be used to train and test the camera. No pictures or logs are sent before a yes or after a no. A phone that says yes gets a cookie with its own key, so that it can delete its pictures later.

- **It needs `TRAINING_CODE`.** Keep that one when you turn asking off again: without it nobody can look at what was sent, and those phones can't delete it any more.
- **Tell the people who play on your server how they can reach you** when they are in a picture.
- **Knurl sends the pictures to your server and to nobody else.** Do you show them to others, such as an AI service? Then fill in the names of those companies in `TRAINING_AI`, for example "Company A and Company B", so that the page names them before people say yes. Without names it says that you can show them to others. You decide what happens with them, so check which privacy rules hold where you live.
- **Each picture and log keeps which names its yes was to.** Did you fill them in or change them later? Then what came before that isn't for those companies. `/training` shows it, and in a download it's in `ai` and `yes`, in `pictures.jsonl` and `logs.jsonl`. Knurl only says it: nothing stops you from sending a file somewhere.
- **They are apart from those of your own phones:** at `/training` under "Visitors", and in a download in the folder `visitors`. **Never train or test on that folder.** Look at an evening, delete the pictures with a person in them, and choose what the rest is for. You can only do that when all pictures of the evening are on the page.
  - **For training:** delete the pictures with a wrong score too. In the next download it's in `training`. A new picture, or a score that somebody changes, takes the evening back to "Not yet".
  - **For testing:** keep the ones with a wrong score, because those are the hard ones, and correct their scores yourself before you test. It's in `test-only`. A new picture takes it back to "Not yet".
  - **For testing is for the whole phone:** nothing from it goes into a training any more, because its other evenings are of the same board. It's only possible as long as nothing of that phone was downloaded for training. Knurl can't see that two phones look at the same board, so check that yourself before a test.
- **When somebody asks you to delete a picture,** look for the day and the time: the page shows until when each evening was, and the time of each picture.
- **They are deleted from your server after a year,** also from the copies that the script below fetched, the next time it runs. Copies that you gave to others aren't.
- **How much room:** at most `TRAINING_VISITORS_MAX_MB` (1,000) together, apart from `TRAINING_MAX_MB`. A phone can send 250 MB a day, a home 400 MB and all of them together 600 MB. When it's full, the page doesn't ask, and scoring goes on. Board sessions don't count for the limits of a day, because a whole club can send from one address. They get at most four fifths of this room, so they never stop a visitor from saving pictures in games.
- **Going back to a version from before this:** that one counts them towards `TRAINING_MAX_MB`, so set that higher meanwhile, or your own phones may stop saving. It keeps them in `test-only`. A version that has visitors but not yet "For testing" keeps what is for testing in `visitors`, and doesn't let you tick it for training. Did you turn on a visitor's phone with the code while that version ran? Then enter the code on it once more after going forward again. Otherwise what it sends still counts as a visitor's.
- **Going back to a version from before board sessions** (pictures that people send of their own board, without a game): it shows, downloads and deletes them as evenings of visitors. Its download doesn't say which picture is which. Nothing of that is lost: it's there again after going forward, also in a new download. What comes in meanwhile counts as a yes to the old text, so it's not for an AI service.

**Does a web page get a sharp picture from your phone's camera?** Open `/camera-test` on that phone. It says how large and how sharp the picture is, and sends nothing. Nothing links to this page.

**How fast would a larger camera model be on a device?** Open `/speed-test` there. It measures how long a look takes with three networks, in full and in half precision, and sends nothing. It needs six files that aren't in Knurl: `knurl-darts-0.0.901.onnx`, `902` and `905` to `908`, in the folder for a model that is only a trial. Nothing links to this page either. With `/speed-test?b2` it leaves out the largest one (`905` and `906`).

With `/speed-test?cores` it measures the model of now on the processor, with one, two and four of its cores. A browser only allows more than one when the page comes with the headers `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`. The server sends them with this page only, so a proxy in front of it has to let them through.

**A computer that counts for a camera phone** is still being tried out, so nothing links to it. Open the score page of a room on the computer with `?counts` behind its address, such as `/r/K7QP2M/scoreboard?counts`. It shows a number. Then open the camera page on the phone with that number, such as `/r/K7QP2M/camera?computer=47`, and say yes there. During a game the phone sends still pictures of the board straight to that computer, which looks at them with the same camera model. The phone keeps the rules and sends the score, and looks by itself when the computer doesn't answer. So a game goes on as always when the computer sleeps. It counts no better than the phone: it's the same model. It doesn't work with `CAMERA_ON_TV=false`.

**How fast would a computer look at the pictures of a phone?** Open `/computer-test` on the computer and scan its code with a phone on the same network. The phone sends still pictures straight to the computer, and that runs the camera model of now on them. The phone shows how long each step takes, also with another tab in front on the computer, and when the computer gives no answer. It also says whether the browser on the computer hears late that the graphics chip is done, as Firefox before 164 does, and whether the page got round that. Nothing is saved. It doesn't work with `CAMERA_ON_TV=false`, because the two find each other as for the camera on the TV. Nothing links to this page.

### Darts from other boards

Under "Ask for darts from other boards" at `/training` you make one link for many people, such as friends or a club. Whoever opens it on a phone is asked first. Then they send photos of their own empty board, and pictures of their darts in it, without a game.

- **It works without `TRAINING_ASK`.** It only needs `TRAINING_CODE`. There is one link at a time, for a number of sessions and until a date, and you can show it again for as long as it works.
- **Stopping the link stops everybody at once,** also who is busy. What was sent stays, and they can still delete it.
- **Each session is an evening under "Visitors".** What stands above about looking, choosing, downloading and the year also holds for it. In the download it has one more file, `session.jsonl`, and each picture says which one it is; the README in the download explains both.
- **For a phone that you turned on yourself,** or that came in with a link for one phone, what the session may be used for follows what you chose for that phone.
- **The list also says on what kind of phone it was,** as far as the browser says: the model, the system, the browser and which camera. That helps to find out on which phones the camera works well. It's only kept when the text before the yes named it, and it goes with the session.
- **A session takes about 18 MB.** The page says when more are chosen than fit.

### Fetching them with a script

Instead of downloading each evening at `/training`, a computer can fetch what is new or changed. It needs this repository and Node 24 or newer, and no build:

```sh
node apps/server/src/training/fetch-evenings.ts --server https://knurl.example.com --code-file ~/.config/knurl/training-code.txt --to ~/knurl-evenings
```

- **The code is only in that file,** not in the command or an address. Make sure that nobody else can read the file.
- **It deletes nothing on the server,** and an evening that it fetched counts as downloaded at `/training`.
- **An evening is fetched 6 hours after its last picture or log,** when nothing can be added to it any more. `--going` fetches it now.
- **To hold one evening back,** add `--skip` with the name of its folder in a download, or the last 12 signs of that. It can be there more than once. The evening stays on the server and isn't counted as downloaded. One that was fetched before isn't fetched again either, so its phone doesn't count as used for training by it. That counts for the whole phone: to keep one free for a test, skip all its evenings, and don't download everything at `/training`. What was deleted still goes from the copy, and after another choice the copy goes back to `visitors`. The next run without `--skip` fetches what changed. When there is no such evening, the script stops and fetches nothing.
- **It prints one line per evening,** and keeps them in `summary.txt`: how many games, pictures and logs, and whether they may be used for training. There are no names in it.
- **When someone deletes their pictures and logs,** or you delete those of one phone, the copy goes too, also when nothing of an evening is left, and also when you deleted the evening on the server before or after that.
- **When someone no longer allows training,** or you mark a phone as only for testing, its part of the copy moves to `test-only`. The other way round only happens when the evening is fetched again.
- **When you delete whole evenings at `/training`,** for example to make room, the copies stay, and the script says so. Did someone ask you to delete it? Then run it once with `--delete-copies`.
- **When an evening can't be fetched,** the script goes on with the others, names it at the end, and stops with an error. Deletes come first, so those are done.
- **When the server loses something,** the copy stays as it is, and the script says so.

**Do you train or test on pictures of [visitors](#ask-everybody)?** They can delete them at any time, and all of them go after a year. The script's own folder follows that by itself, but a training or test set that you copied elsewhere doesn't. So:

- **Keep the `sha256`** of each picture with `"visitor": true` in `pictures.jsonl`, also in your own set.
- **Before each training,** throw away each of those that isn't in `visitors-allowed.txt`, and before each test each of those that isn't in `visitors-test.txt`. They have one line for each picture that may be used for that now, as `sha256sum` writes it. The script writes them again each time it has seen the server's list.
- **Is the file older than a day, or isn't it there?** Then run the script first. Until then, don't use visitors' pictures.
- **Compare two models only on the pictures that are there at that moment.** Otherwise a delete in between changes the result.

It refuses a folder in a git repository, so that no picture is published by accident.

### Test evenings

To find out how good the camera model is, you need games in which people entered every dart themselves. Under "Save pictures and camera log", turn on **Test evening** between games. For everyone in that room, no camera scores then: enter every dart on a remote. The camera pages and the TV say so.

It goes off when you turn it off between games, when no phone saves pictures any more, or after 2 hours without a picture, but never during a game. A phone that is only gone for a moment doesn't end it; after 5 minutes it does. The pictures become an evening of their own at `/training`, which always stays "Test only", and are in a separate folder in the download.

## Updating

```sh
git pull
docker compose up -d --build     # add -f docker-compose.yml -f docker-compose.https.yml if you use HTTPS
```

The database schema migrates automatically on start.

## Logs

Knurl writes its log to standard output, so Docker keeps it. Request lines show only the network part of a client address (`203.0.113.0/24`, or a /48 for IPv6) and paths with room codes and player names replaced; set `LOG_CLIENT_ADDRESS` to `none` to leave addresses out or `full` to keep them. What Knurl stores is summed up in [privacy](privacy.md). Docker's default `json-file` driver never deletes old log lines, so on a server that runs for months they can fill the disk. The Compose files here rotate the logs: at most three files of 10 MB per container. With `docker run`, pass the same limits:

```sh
docker run -d --name knurl --log-opt max-size=10m --log-opt max-file=3 -p 8080:8080 -e TRUST_PROXY=false -v knurl-data:/data knurl
```

Or set them once for every container in `/etc/docker/daemon.json` (`"log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" }`) and restart Docker; containers created afterwards use them.

## Errors from browsers

When a screen or the camera model fails in a browser, the page reports it to the server, which writes one `client error` warning to its log: the error message and stack, the route pattern (such as `/r/:code/remote`, never the room code itself), the app version and the browser's user agent. Room codes, player ids and names in paths are replaced with placeholders, no IP address is logged for these reports, and each field is capped (the stack at 2,000 characters). The same error is logged once per 10 minutes, and the next line says how often it repeated in between. The server accepts at most 10 reports a minute from one address (an IPv6 /64 counts as one address) and logs at most 20 reports, and at most 48 KB of them, a minute in total: about 70 MB a day at the very worst.

The app version is the commit the image was built from: the build reads it from the `.git` files in the checkout (`.dockerignore` keeps only `HEAD`, `packed-refs` and `refs/heads`), so a plain `docker build` or a deploy tool that clones the repository gets it without extra settings. To set it yourself, pass the `KNURL_VERSION` build argument:

```sh
docker build --build-arg KNURL_VERSION=2026.12.1 -t knurl .
```
