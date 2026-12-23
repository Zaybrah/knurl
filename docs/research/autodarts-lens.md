# Autodarts Lens, its competitors, and the open-source landscape

*Research for Knurl (working name at the time: Tungsten), December 2026. Author: research agent for the DartsMachine workstream. Every product claim links to its source. Prices are as published in late 2026 and change often.*

> **Update, 19 December 2026:** Gerrit chose the name **Knurl**, Apache-2.0 for the model with a CC BY 4.0 dataset, steel-tip only, and a first version with local play, self-hosting and a public demo site. The decisions are recorded in `docs/decisions/` in the Knurl repository. The section below is kept as it was written.
>
> **Update, 23 December 2026:** if Knurl collects training pictures itself, they will not be published after all ([decision 0007](../decisions/0007-own-pictures-private.md)). Where this research proposes an open or public dataset of corrections, that no longer applies.

## What you need to decide

1. **The name.** "Tungsten" is taken in exactly our space: [Tungsten Darts](https://tungstendarts.app/) is a live iOS/Android/web darts app with free phone-camera auto-scoring and a 3-camera kit. I propose **Knurl**, **Steeltip** or **Bristle** instead (see [Name check](#7-name-check)).
2. **Whether you agree with the positioning below.** Free phone scoring is no longer a gap: Autodarts Lens, Dartsmind, DartsOn and Tungsten Darts all do it. Our edge has to be openness: an open model, open data, self-hosting, an open game protocol, and features that only an open project can offer.
3. **The questions at the end** ([Open questions](#9-open-questions-for-gerrit)), mainly: steel-tip only, online play in the MVP or not, and how the detection model should be licensed.

## Summary

- **Autodarts Lens** is the phone-camera scoring mode inside the Autodarts app. Winmau (the dartboard maker) launched it on 3 September 2026 at IFA Berlin, together with a new app and the Autodarts X camera ring ([press release](https://finance.yahoo.com/technology/articles/winmau-redefines-future-darts-launch-120400671.html)). Detection runs on the phone itself. It is free for 5 matches every 30 days; unlimited use needs Autodarts Plus at €6.99/month or €69.99/year ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/), [Plus docs](https://docs.autodarts.com/getting-started/autodarts-plus/)).
- **Users like the zero-hardware start but report accuracy around 85–90%** with Lens, with misreads near the wires (T20 read as T1) and hidden darts ([Reddit](https://www.reddit.com/r/Darts/comments/1w9oe4n/autodarts_lens_thoughts/), [App Store reviews](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)). Multi-camera systems claim 99.5–99.8%.
- **One camera has a hard physical limit:** a dart hidden behind another dart cannot be seen. Autodarts says so itself and recommends a multi-camera setup if Lens becomes your main way to play ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).
- **The open-source side is fragmented and small.** There is one solid paper (DeepDarts, 2021) with a CC BY 4.0 dataset of 16k images, a handful of hobby projects, and an AGPL open-source online darts site (Lidarts). Nothing combines phone detection, a web game platform and self-hosting. Several of the best-known projects cannot be reused because they have no license or a non-commercial one.
- **A phone-based design is technically feasible now.** WebGPU ships in every major browser, including Safari on iOS 26 ([WebKit](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)). That makes in-browser detection on the phone realistic, with no app install. The main technical risks are accuracy on a single angle and iOS camera quirks in home-screen web apps.
- **Recommendation:** build an AGPL, self-hostable web platform where any phone becomes a camera, a scoreboard or a remote. Make the detection model and the training data fully open, and let every manual correction (opt-in) become new training data. Support two phones at once to beat the single-angle limit, and publish an open event protocol so other cameras and boards can plug in. Start with a 2–3 week detection spike with a clear go/no-go accuracy bar before building the platform.

## 1. Autodarts Lens

### What it is

Lens is a feature of the **Autodarts: Darts Scorer** app (developer Autodarts GmbH) on iOS and Android. It is not a separate app ([Winmau Lens page](https://winmau.com/pages/autodarts-x-lens), [App Store](https://apps.apple.com/us/app/autodarts-darts-scorer/id6759263107)). You point a phone or tablet at the board, the app guides you into position until it sees the whole board at a workable angle, and it then scores darts in real time ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).

Winmau calls Lens "proprietary auto-scoring technology" and the "hero feature" of the app ([press release](https://finance.yahoo.com/technology/articles/winmau-redefines-future-darts-launch-120400671.html)). The Autodarts founder described it as "our new Lens AI model" that turns the phone into "a self-contained Autodarts device" ([Reddit announcement](https://www.reddit.com/r/Darts/comments/1w5p46d/winmau_autodarts_x/)).

### Hardware and setup

From the [Lens docs](https://docs.autodarts.com/getting-started/detection/lens/):

- **Phone:** iOS 18+ (ideally with a Neural Engine) or Android 7.1+ (ideally with an NPU). Detection runs on the device, so newer phones work better.
- **Store-only:** on Android, dart detection does not work if the app was installed from an APK or another store.
- **Mount:** a tripod or phone holder is "strongly recommended". If the phone moves, it has to find the board again. Winmau sells a Device Stand for £29.99, or £59.99 bundled with 12 months of Plus ([Winmau](https://winmau.com/pages/autodarts-x-lens)).
- **Light:** a light ring gives the best results; without one "accuracy can drop noticeably".
- **Position:** about a metre in front of the board, off to one side.

### How the phone companion works

There are two modes ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)):

1. **Same device:** the phone that runs the game also scores it. The docs admit the catch: the phone sits a metre from the board, "exactly where you can't easily read it".
2. **Remote scoring:** the phone runs "Lens Detection Mode" as a dedicated camera, and the match runs on a PC, tablet or TV browser.

This is the closest thing to our idea. The difference: in Autodarts the phone is only a camera, and everything runs through autodarts.io.

### Accuracy

Autodarts publishes no accuracy figure for Lens. The docs explain the main limit: with one angle, "now and then a dart lands directly behind another and stays out of sight". When you pull the front dart out, Lens picks up the hidden one mid-turn ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)). User reports, all from the first weeks after launch:

- "Around 85%", with T20s counted as T1s near the wire, and pulling a dart from the outer bull causing the next three darts to read as 25 ([Reddit, Sept 2026](https://www.reddit.com/r/Darts/comments/1w9oe4n/autodarts_lens_thoughts/)).
- "Like 90% acc from my Fold 7" after 3,000 darts, using the official stand (same thread).
- "I would expect at least 95% accuracy, but I was fixing darts multiple times a round" ([App Store review](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)).

### Pricing and lock-in

- **Free:** 5 Lens matches per 30 days, counted from your first Lens match; a match counts once 9 darts are thrown; unused matches don't roll over ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).
- **Autodarts Plus:** €6.99/month or €69.99/year in the app ([Plus docs](https://docs.autodarts.com/getting-started/autodarts-plus/)); £5.99/£59.99 in the UK ([Winmau](https://winmau.com/pages/autodarts-x-lens)); $6.99/month in the US ([press release](https://finance.yahoo.com/technology/articles/winmau-redefines-future-darts-launch-120400671.html)).
- **What Lens can't do:** the AI referee and referee-protected tournaments need a multi-camera setup, even with Plus ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/#what-lens-cant-do)).
- **Lock-in:** an account is required, the model is closed, and scoring only feeds the Autodarts platform. The Autodarts GitHub organisation publishes only its documentation (GPL-3.0); the detection software is not open source ([GitHub](https://github.com/orgs/autodarts/repositories)).

### Release status

Generally available since September 2026, still maturing: a camera zoom function was missing at launch and "planned for the next update" ([Reddit](https://www.reddit.com/r/Darts/comments/1w5p46d/winmau_autodarts_x/)). Recent store updates added local tournaments for Lens and Autodarts X devices ([Google Play](https://play.google.com/store/apps/details?id=com.autodarts.play&hl=en_AU)).

## 2. The Autodarts ecosystem and competitors

### Autodarts in short

Autodarts started as free DIY software: three USB cameras around the board, a computer (Raspberry Pi 5, Jetson Nano, Intel NUC or similar), and play in the browser at autodarts.io, with "accuracies of up to 99% possible" ([autodarts.diy](https://autodarts.diy/)). Players report DIY builds for under £100 ([Reddit](https://www.reddit.com/r/Darts/comments/1w6282e/new_winmau_autodarts_x_auto_scoring_system/)). The software installs as a service with a one-line script ([Reddit](https://www.reddit.com/r/Darts/comments/1v0s4du/my_autodarts_setup_is_finally_where_i_want_it/)).

Winmau, the dartboard maker, now backs it and says Autodarts has 200,000 registered users and a 40,000-member Discord ([press release](https://finance.yahoo.com/technology/articles/winmau-redefines-future-darts-launch-120400671.html)). There are now four detection options: Lens, Winmau Autodarts X, Autodarts Desktop (your own cameras) and a headless Linux install, plus manual scoring ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)). All of them cross-play on one platform ([Reddit, Discord mod](https://www.reddit.com/r/Darts/comments/1w5p46d/winmau_autodarts_x/)).

A community ecosystem has grown around it, such as [darts-caller](https://github.com/lbormann/darts-caller) (a voice caller that reads autodarts.io match events) and [autodarts-desktop](https://github.com/lbormann/autodarts-desktop) (an extension manager).

### Comparison

Accuracy figures are each vendor's own claim unless noted.

| Product | Type | Cameras | Price (hardware) | Subscription | Claimed accuracy | Open? | Online play | Offline |
|---|---|---|---|---|---|---|---|---|
| [Autodarts Lens](https://docs.autodarts.com/getting-started/detection/lens/) | Phone app | 1 (phone) | €0 + stand (£29.99, optional) | 5 matches/30 days free; Plus €6.99/mo for unlimited | None published; users report ~85–90% ([Reddit](https://www.reddit.com/r/Darts/comments/1w9oe4n/autodarts_lens_thoughts/)) | Closed | Yes (autodarts.io) | Account needed |
| [Autodarts DIY](https://autodarts.diy/) | Software + your cameras | 3 USB | ~£50–100 parts ([Reddit](https://www.reddit.com/r/Darts/comments/1w6282e/new_winmau_autodarts_x_auto_scoring_system/)) + computer | None for scoring | Up to 99% | Closed, free | Yes | Detection local, games online |
| [Winmau Autodarts X](https://winmau.com/products/winmau-autodarts-x-automatic-darts-scoring-system) | Camera ring | 4 HD | £449.99 (on sale £399.99) | 3 months Plus included | 99.8% ([retailer](https://premierdarts.co.uk/products/winmau-autodarts-x-the-complete-autoscoring-system)) | Closed | Yes | No PC needed |
| [Autodarts Vantage](https://winmau.com/products/autodarts-vantage) | Camera arms | 3 | €299 + PC + Plasma light ([comparison](https://tungstendarts.app/alternatives.html)) | Optional | "Over 99%" ([Dartshopper](https://www.dartshopper.com/autodarts-vantage-winmau-plasma/)) | Closed | Yes | PC needed |
| [Scolia Home 2](https://scoliadarts.com/scolia-home2/) | Wall-mounted ring | 3 | €819 ex VAT; FLEX from €499 ex VAT ([comparison](https://tungstendarts.app/alternatives.html)) | FLEX: 1,000 throws/month free, then €11.95/mo ([Scolia FLEX](https://scoliadarts.com/flex/)) | ~99.5% (Pro ~99.8%) ([Scolia](https://scoliadarts.com/compare/)) | Closed | Yes | — |
| [Target Omni](https://www.target-darts.co.uk/omni-auto-scoring-system) | Camera ring | 4 HD | €599.99 ([comparison](https://tungstendarts.app/alternatives.html)) | DartCounter Ultimate trial, then optional | 99.7%, catches bounce-outs | Closed, DartCounter only | Yes | Needs Wi-Fi + app |
| [Unicorn SEER](https://unicorn.playwiththebest.com/seer-autoscoring-dartboard-system.html) | Camera ring | 4 HD | £349.95 ([comparison](https://tungstendarts.app/alternatives.html)) | None (Darts Orakel app) | "Up to 100%" ([Dartshopper](https://www.dartshopper.com/unicorn-seer-autoscoring-system/)) | Closed | Yes | — |
| [Dartsmind](https://apps.apple.com/us/app/dartsmind/id1018594473) | Phone app | 1, or 2 phones | €0 | Pro $14.99/yr; video play costs coins | "Accurate"; one user reports ~95% ([Reddit](https://www.reddit.com/r/Darts/comments/1j8c1gr/dartsmind_incredible/)) | Closed | Yes | Fully on-device, works offline |
| [DartsOn](https://dartson.app/camera-auto-scoring/) | Phone app | 1 | €0 | ~€25/yr (user review on that page) | "97%+" | Closed | Yes | Fully on-device, offline |
| [Tungsten Darts](https://tungstendarts.app/) | Phone app + kit | 1, or 3-camera kit | Kit €180 (beta) | None; free and unlimited phone scoring | — | Closed | Yes | Local play offline |
| [Target Virt](https://www.target-darts.co.uk/virt) | Streaming cameras | 2 (board + player) | — | DartCounter | No scoring, video only | Closed | DartCounter only | — |
| [GRANBOARD 3s](https://granboards.com/product/gran-board-3s-blue/) | Electronic soft-tip board | 0 (sensors) | $309 | — | Sensor-based | Closed | Yes | — |
| [DartCounter](https://dartcounter.net/) | Scoring app | 0 (Omni/Virt add-ons) | €0 | Ultimate (monthly/yearly) | — | Closed | Yes, large player base | — |
| [Lidarts](https://github.com/mischkadb/lidarts) | Online darts website | 0 (Jitsi video) | €0 | None | — | **AGPL-3.0** | Yes | — |

Two things stand out:

- **Phone scoring is now a crowded, cheap market.** Dartsmind, DartsOn and Tungsten Darts all run detection on the phone, and Tungsten Darts gives it away free and unlimited. Autodarts' 5-matches cap is the least generous of the group.
- **Nobody is open.** Every scoring product is closed and tied to one platform. Target Omni only works with DartCounter. The only open-source online platform (Lidarts) has no auto-scoring.

## 3. What users praise and complain about

### Praise

- **Easiest way to start.** "By far the easiest way to get started with Autodarts to date… Everyone has a phone" ([founder, Reddit](https://www.reddit.com/r/Darts/comments/1w5p46d/winmau_autodarts_x/)). Lens drew DartCounter users over: "I won't be renewing my DartCounter subscription" ([Reddit](https://www.reddit.com/r/Darts/comments/1w7b508/target_dartcounter_vs_winmau_autodarts_lens_how/)).
- **Openness to many detection methods.** "The fact that you can use a DIY setup, Lens, or their own proprietary scoring is a big win over DartCounter's closed system" ([App Store review](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)).
- **Player pool.** Around 4.1K players online on Autodarts versus 1.4K on DartCounter in early September ([Reddit](https://www.reddit.com/r/Darts/comments/1w7b508/target_dartcounter_vs_winmau_autodarts_lens_how/)).
- **Stability compared with DartCounter/Omni:** "Literally no app crashes like I'm getting regularly on DartCounter, no Omni crashes mid game" (same thread).
- **DIY value.** "99% accurate and so easy" for a £50 build ([Reddit](https://www.reddit.com/r/Darts/comments/1ikr4wf/50_autodarts_setup/)). The friendly Discord gets frequent mentions ([Reddit](https://www.reddit.com/r/Darts/comments/1tkoewe/autodarts_how_is_it/)).
- **Phone apps feel like good value.** Dartsmind: "For £12.99 a year it's a bargain" ([Reddit](https://www.reddit.com/r/Darts/comments/1s4zxkw/dartsmind_app/)); some users even found its single camera more accurate than 3-camera Autodarts in early 2025 ([Reddit](https://www.reddit.com/r/Darts/comments/1ivg5op/dartsmind_autodarts_dartit/)).

### Complaints

- **Lens accuracy.** "Pretty awful… got a score wrong quite frequently" ([Reddit](https://www.reddit.com/r/Darts/comments/1w6282e/new_winmau_autodarts_x_auto_scoring_system/)); misreads near wires and after pulling darts ([Reddit](https://www.reddit.com/r/Darts/comments/1w9oe4n/autodarts_lens_thoughts/)).
- **Corrections and fair play.** A user who corrects T1-read-as-T20 suspects "a lot of players online not doing this" (same thread). One reviewer couldn't fix some darts at all ([App Store](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)).
- **The phone is where you can't see it,** and mirroring to a bigger screen didn't help: "no way to navigate to the actual game on the second screen" ([App Store](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)). Autodarts' own docs make the same point ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).
- **Crashes and sign-outs mid-game** ([App Store](https://apps.apple.com/us/app/6759263107?see-all=reviews&platform=iphone)).
- **No zoom** at launch ([Reddit](https://www.reddit.com/r/Darts/comments/1w5p46d/winmau_autodarts_x/)).
- **Subscription fatigue.** "Oh. It's a subscription thing. I am so surprised." ([Reddit](https://www.reddit.com/r/Darts/comments/1w6282e/new_winmau_autodarts_x_auto_scoring_system/)); "expensive unless you play over 3 legs per day vs Dartsmind" ([Reddit](https://www.reddit.com/r/Darts/comments/1w9oe4n/autodarts_lens_thoughts/)).
- **Matchmaking waits** and no open lobby ([Reddit](https://www.reddit.com/r/Darts/comments/1w7b508/target_dartcounter_vs_winmau_autodarts_lens_how/)).
- **Grouped darts on one camera** are the classic single-camera failure ([Reddit](https://www.reddit.com/r/Darts/comments/1h68ib0/autoscoring_using_the_phone_camera/), [Reddit](https://www.reddit.com/r/Darts/comments/1ikr4wf/50_autodarts_setup/)).
- **Paying for video.** Dartsmind's coin system for video matches is widely disliked. The developer says it covers streaming costs ([Reddit](https://www.reddit.com/r/Darts/comments/1ipy2f7/dartsmind/)). One reviewer suggested sending a short clip or photo per dart as "proof" instead of a live stream ([App Store](https://apps.apple.com/gb/app/dartsmind/id1018594473)).
- **Black darts on black segments** are hard for change-detection systems ([Reddit](https://www.reddit.com/r/Darts/comments/1kdqf44/autodarts_accuracy/)).

## 4. Open-source landscape

### The key paper: DeepDarts (2021)

[DeepDarts](https://arxiv.org/abs/2105.09880) (McNally et al., CVPR Sports workshop) predicts dart scores from one image taken from any angle. Its idea: treat each keypoint (four calibration points on the double ring plus each dart tip) as a small "object" that a YOLO-style detector finds. The four calibration points give a homography: a mapping from the camera image to a top-down view of the board. From there, the score follows from each tip's distance and angle to the centre.

- **Results:** total score correct in 94.7% of test images on the main dataset (15k face-on smartphone photos), and 84.0% on a harder multi-angle set with only 830 training images. Note that this metric counts a whole board image as correct only if *all* darts on it sum correctly, so per-dart accuracy is higher.
- **Dataset:** ~16k annotated images, **CC BY 4.0** ([IEEE DataPort](https://ieee-dataport.org/open-access/deepdarts-dataset)).
- **Code:** [wmcnally/deep-darts](https://github.com/wmcnally/deep-darts), 177 stars, last updated 2021, **no license file** (so the code is all rights reserved; the ideas and dataset are usable).

### Projects

"AGPL fit" says whether Knurl can reuse the code under its AGPL-3.0 license.

| Project | What it is | License | Maturity | AGPL fit / what's reusable |
|---|---|---|---|---|
| [DeepDarts](https://github.com/wmcnally/deep-darts) | Single-image keypoint detector (paper code) | None (code); CC BY 4.0 (data) | Research, 2021 | **Dataset yes** (with attribution). Code no. Method yes. |
| [bnww/dart-sense](https://github.com/bnww/dart-sense) | YOLOv8, DeepDarts data + 8k more images, phone streams video to a Python app | "Non-commercial, non-distributable" (README) | MSc project, 78 stars | **No.** Can't redistribute code, model or the 8k extra images. |
| [dmall00/OpenDarts](https://github.com/dmall00/OpenDarts) | React Native app + Python YOLO server + Kotlin backend, self-hostable | CC BY-NC-SA 4.0, derived from dart-sense | WIP, 7 stars | **No** (non-commercial clause is incompatible). Good architecture reference. |
| [OpenDartboard](https://github.com/OpenDartboard/OpenDartboard) | Raspberry Pi Zero 2 W + 3 cameras, C++/OpenCV, outputs `T20`/`S5` over a WebSocket API, pluggable detectors | GPL-3.0 | Early, v0.1.3, active Dec 2026 | **Yes** (GPLv3 combines with AGPLv3). Natural partner: adopt or bridge its WebSocket notation. |
| [cycle-five/dart-scorer](https://github.com/cycle-five/dart-scorer) | One USB webcam, 63-class YOLO (one class per segment) + homography cross-check, video or audio trigger, built-in labelling tool | AGPL-3.0 | Personal project, active | **Yes.** Useful ideas: confidence by agreement between model and geometry; audio trigger; fast labelling loop. |
| [timojeschke/opendarts](https://github.com/timojeschke/opendarts) | Web app + 3-camera detection on 3D-printed arms | AGPL-3.0 | New, active | **Yes.** |
| [Lidarts](https://github.com/mischkadb/lidarts) | Open-source online darts website with Jitsi video | AGPL-3.0 | 52 stars, last push June 2025 | **Yes.** Reference for online play, lobbies and video. |
| [hanneshoettinger/opencv-steel-darts](https://github.com/hanneshoettinger/opencv-steel-darts) | Classic OpenCV, 2 webcams, Pi 3 | GPL-3.0 | Old (2020), 293 stars | Yes, but dated. |
| [lksmlr/autodarts](https://github.com/lksmlr/autodarts) | 3-camera scoring (not the official Autodarts) | Apache-2.0 | Small | Yes. |
| [teddycool/DartScore](https://github.com/teddycool/DartScore) | Camera detection experiment with web UI | GPL-3.0 | Small | Yes. |
| [Der-Penz/Scored](https://github.com/Der-Penz/Scored) | YOLO11 keypose: 4 board points + tip + flight | None | WIP | No (inspiration only). |
| [LarsG21/Darts_Project](https://github.com/LarsG21/Darts_Project) | OpenCV + markers around the board, university project | None | 97 stars, 2024 | No. |
| [VerneriLop/Dartsight](https://github.com/VerneriLop/Dartsight) | Planned two-phone app, classic CV first | None | Just started, no CV yet | No. |
| [superdarts](https://github.com/WittorioJaro/superdarts), [scoremate](https://github.com/scoremate-app/scoremate) | Self-hostable scoring apps (no camera yet / camera planned) | MIT / GPL-3.0 | New | Yes. UI and game-mode references. |

**Datasets beyond DeepDarts:** Roboflow Universe hosts many small dartboard and dart datasets, several under CC BY 4.0, such as [dartboard detection](https://universe.roboflow.com/darts-dmwtf/dartboard-detection) and the 507-image set in [ai-dartboard-scorer](https://github.com/Khoro2001/ai-dartboard-scorer). They are small and inconsistent, so they are a supplement, not a foundation.

### What this means

- The only large open dataset is DeepDarts, and it comes from two board setups photographed in 2021. **Data is the real bottleneck**, and nobody runs an open data effort. That is the gap a community project can fill.
- **License traps to avoid:** dart-sense and OpenDarts look like ready-made solutions but can't be used. Projects with no license can't be copied either.
- **Ultralytics YOLO** (the most popular training framework) is AGPL-3.0, and Ultralytics says models trained with it are AGPL too ([Ultralytics](https://www.ultralytics.com/license), [YOLOv8 docs](https://docs.ultralytics.com/models/yolov8)). For an AGPL project that is legally fine. It does mean our model weights would be AGPL, which stops others (for example, a closed app or a board maker) from reusing the model. If you want the model to be reusable more widely, train with an Apache-2.0 detector such as [YOLOX](https://github.com/Megvii-BaseDetection/YOLOX) or [RT-DETR](https://github.com/lyuwenyu/RT-DETR) instead. This is open question 5.

## 5. Technical feasibility of a phone-based design

### How detection works

The proven pipeline, used by DeepDarts, dart-sense, cycle-five and Scored:

1. **Trigger:** watch the video cheaply for change (frame differencing) and only run the model when something lands. cycle-five also uses the impact sound as a trigger ([README](https://github.com/cycle-five/dart-scorer)). Autodarts-style systems compare against a "before" image ([Reddit](https://www.reddit.com/r/Darts/comments/1kdqf44/autodarts_accuracy/)).
2. **Detect:** one neural network finds the four calibration points and every dart tip.
3. **Map:** the homography turns tip positions into board coordinates, then into a segment (T20, D16, bull).
4. **Track the turn:** a new tip is a new dart; tips disappearing together is the takeout; a dart that appears and is gone a moment later, or a 3-dart turn with fewer tips, is a likely bounce-out. A cheap check on top (does the segment the model sees match the geometry?) gives a confidence value. Low confidence asks the player to confirm.

Keeping board coordinates, not just segments, is valuable: it gives heatmaps, grouping size and per-target accuracy for training analytics.

### One phone or several

- **One phone** works for most darts but cannot see a dart hidden behind another. Autodarts' workaround (pick up the hidden dart when the front one is pulled) is reasonable and worth copying ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).
- **Two phones** from different angles fix most occlusion. Dartsmind already offers a dual-device mode ([App Store](https://apps.apple.com/us/app/dartsmind/id1018594473)); Lens does not. Each phone computes board coordinates through its own homography, so fusing them is simple: match darts by position and trust the camera with the clearer view. People have old phones in drawers; making a second phone useful is a strong and cheap differentiator.

### Where to run the model

| Option | Pros | Cons |
|---|---|---|
| **In the phone's browser** (ONNX Runtime Web or LiteRT.js on WebGPU) | No install, private, works offline, scales for free | Depends on phone speed; battery and heat |
| **Native app** (Core ML, LiteRT/NNAPI) | Fastest; full camera control (zoom, exposure lock) | App store friction and fees; two codebases |
| **Home PC / server** (phone streams video over WebRTC) | Any phone works; bigger models | Needs a machine and good Wi-Fi; more latency |

Browser inference is now realistic:

- **WebGPU** ships by default in Chrome, Edge, Firefox and Safari, including Safari on iOS/iPadOS 26 ([web.dev](https://web.dev/blog/webgpu-supported-major-browsers), [WebKit](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)). Older iPhones on iOS 18 do not have it and would fall back to slower WebAssembly.
- **ONNX Runtime Web** has a WebGPU backend and a WASM fallback ([docs](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html)); people already run YOLO in the browser with it ([example](https://github.com/nomi30701/yolo-object-detection-onnxruntime-web)). ONNX Runtime is MIT-licensed.
- **LiteRT.js** (Google's TensorFlow Lite for the web, July 2026) runs the same `.tflite` file as Android/iOS via WebGPU, with experimental WebNN for NPUs ([Google](https://developers.googleblog.com/litertjs-googles-high-performance-web-ai-inference/)).
- **requestVideoFrameCallback** lets a web page process each new camera frame exactly once ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)).

**Latency** should not be the problem: the model only runs when the trigger fires, a few times per turn. Players accept a fraction of a second. Target Omni advertises under 0.1 s ([A-Z Darts](https://a-zdarts.com/products/target-omni-scoring-system)), but phone apps are clearly accepted at slower speeds. Actual inference times on mid-range phones are unknown and are the first thing the spike must measure.

### PWA or native

Start as a web app (PWA). It is the purest form of "zero install", and it gives one codebase for camera, scoreboard and remote. The known risk is iOS: camera access in apps added to the home screen has a long history of bugs (repeated permission prompts, frozen video) ([STRICH knowledge base](https://kb.strich.io/article/29-camera-access-issues-in-ios-pwa), [WebKit bug 215884](https://bugs.webkit.org/show_bug.cgi?id=215884)). Mitigation: run the camera role in a normal Safari tab, and keep the door open for a thin native wrapper later (for example Capacitor) if needed. Note that Autodarts chose native apps and restricts detection to store installs ([Lens docs](https://docs.autodarts.com/getting-started/detection/lens/)).

### Calibration

With the keypoint approach, calibration is automatic in every frame: no clicking on the board, and a nudged phone recovers by itself. A short guided "framing" screen (like Lens's on-screen hints) helps users find a good angle and distance.

### Streaming and online play

- **Within one home:** camera phone, scoreboard (TV/laptop) and remote phone talk through the server over WebSockets. Only events travel (a few bytes per dart), not video.
- **Online:** send events plus a short **proof clip or still per dart** instead of a continuous stream. This is cheap to host and addresses both the fair-play complaint and the Dartsmind video-coin complaint. Live video (WebRTC) can be an option for those who want it. Self-hosters will need a TURN relay for players behind strict NATs, which costs bandwidth.

## 6. Where Knurl can be different and better

Free phone scoring already exists, so "free" alone won't win. The aim is to be the project that the rest of the darts world builds on.

1. **Open everything.** AGPL code, an openly licensed model, and an open dataset (CC BY 4.0, like DeepDarts). No vendor in this market does this.
2. **A data flywheel.** Every manual correction is a labelled example. With explicit opt-in, the camera phone uploads a cropped board image and the corrected label to a public dataset. Each model release gets better on real homes, real lighting and real darts, and anyone can verify its accuracy on a public test set. This is how an open project can catch up with closed ones.
3. **Any phone, any role.** One phone is the camera, a second phone adds a second angle, a third is the remote, and the TV shows the scoreboard. Old phones get a second life.
4. **Self-hostable and offline.** One `docker compose up` on a home server or Raspberry Pi; local play works with no internet.
5. **An open game protocol.** A small published event format (throw, takeout, correction, board state) using the standard notation OpenDartboard already uses (`T20`, `S5`, `D12`) ([OpenDartboard](https://github.com/OpenDartboard/OpenDartboard)). Any detector can feed Knurl: phones, OpenDartboard rigs, DIY cameras, maybe bridges to existing systems. Any app can read from it.
6. **Fair online play without paid video.** Proof clips per dart, a visible correction history, and the option for the opponent to dispute a dart.
7. **Training analytics from coordinates.** Grouping size, drift over a session, per-double hit rates, heatmaps. Most apps only store segments.
8. **Accessibility.** A voice caller, voice score entry, screen-reader support and high contrast. One DartsOn user said camera scoring helps because they struggle to see what they hit ([DartsOn](https://dartson.app/camera-auto-scoring/)).

### Proposed MVP

**Phase 0: detection spike (2–3 weeks), with a go/no-go gate.**

- Train a baseline detector on the DeepDarts dataset, export to ONNX, and run it in the browser on 3 real phones (an old and a new iPhone, a mid-range Android).
- Measure per-dart accuracy on your own board over 300+ darts, with and without a light ring, plus inference time and battery drain.
- **Gate (proposal):** at least 95% of darts correct with a light ring and the trigger-to-score time under 1 s on a mid-range phone. If browser inference falls short, fall back to inference on a home PC over WebRTC and re-test.

**Phase 1: MVP (local play).**

- Roles: camera, scoreboard, remote, all joined to a "room" via a QR code.
- Games: X01 (301/501 with double out) and Cricket, 1–6 players.
- Auto-scoring from one phone, with a two-tap correction UI and an opt-in "share this correction" button.
- Manual scoring fallback (tap the board).
- Basic stats (3-dart average, checkout %, heatmap).
- Self-host via Docker Compose; a public demo instance optional.

**Phase 2:** two-phone fusion, published protocol spec v0.1, online 1v1 with proof clips, the open dataset and training pipeline, and a bridge to OpenDartboard.

### Proposed architecture

```
 Camera phone(s)                Scoreboard (TV/laptop)      Remote phone
 ┌───────────────────────┐      ┌──────────────────┐        ┌────────────┐
 │ Web app, camera role  │      │ Web app, board   │        │ Web app,   │
 │ trigger → model (ORT  │      │ role             │        │ remote role│
 │ Web/WebGPU, in worker)│      └────────▲─────────┘        └─────▲──────┘
 │ → homography → events │               │ game state            │ commands
 └──────────┬────────────┘               │                       │
            │ events (WebSocket)         │                       │
            ▼                            │                       │
 ┌─────────────────────────────────────────────────────────────────────┐
 │ Knurl server (self-hostable)                                        │
 │ rooms + realtime hub │ rules engine (shared library) │ stats │ DB   │
 │ optional: inference service for weak phones (WebRTC video in)       │
 │ optional: opt-in correction upload → public dataset                 │
 └─────────────────────────────────────────────────────────────────────┘
 Other detectors (OpenDartboard, DIY rigs) ──► same open event protocol
```

Key design choices: the rules engine is a pure library shared by client and server (offline play and easy testing); only events cross the network; the detector is a plug-in behind the protocol, so the phone model is one detector among several. The concrete tech stack is not decided here; it belongs in `docs/decisions/` after the spike.

### Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Single-camera accuracy stays near the 85–90% users report for Lens | Players give up | Go/no-go gate; light ring guidance; two-phone mode; data flywheel |
| iOS camera bugs in home-screen web apps | iPhone users can't use the camera role | Run in a Safari tab; native wrapper as a fallback |
| Phone speed and heat vary widely | Slow or flaky on older phones | Small model; trigger-only inference; home-PC fallback |
| Privacy of uploaded images (homes, faces, children) | Legal (GDPR) and trust | Opt-in only; crop to the board on the device; blur anything outside it; clear data policy |
| Strong free competitors (Tungsten Darts, Dartsmind, Lens) | Hard to attract players | Compete on openness, self-hosting, protocol and community, not price |
| AGPL weights if trained with Ultralytics | Model can't be reused by closed apps | Decide model license early (open question 5) |
| Online cheating | Bad online experience | Proof clips, correction history, disputes |
| Hosting costs (TURN relays, storage) for a public instance | Ongoing cost | Events-only by default; clips are small; self-hosting first |
| Name collision with Tungsten Darts | Confusion, possible trademark dispute | Rename before going public |

## 7. Name check

**"Tungsten" collides directly.** [Tungsten Darts](https://tungstendarts.app/) (developer TheCompagnie, France) is a live darts app on the [App Store](https://apps.apple.com/au/app/tungsten-darts/id6758967193), [Google Play](https://play.google.com/store/apps/details?id=app.tungstendarts.app&hl=en) and the web, with free phone-camera auto-scoring ("Vision"), online play and a 3-camera "Vision Kit" in beta. It is the same product space, so the name should change before the repository goes public.

Candidates I checked (December 2026, via web search, GitHub and DNS lookups; DNS only shows whether a domain is in use, not whether it is for sale, and none of this is a legal trademark search):

| Name | Meaning | Darts apps / OSS using it | Domains | Verdict |
|---|---|---|---|---|
| **Knurl** | The grip pattern machined into a tungsten barrel | None found. Used only as a dart-grip term (e.g. "knurled darts") | knurl.app/.dev/.org/.io in use; knurldarts.app, knurldarts.org free | **Recommended.** Distinctive, short, keeps the "barrel" idea, no software collision found. |
| **Steeltip** | The kind of darts we score | No app; one unrelated GitHub repo; GitHub username free | steeltip.app/.dev/.org/.io and steeltipdarts.app show no DNS | Clear and available-looking, but descriptive (weak as a brand, hard to search for). |
| **Bristle** | What a proper dartboard is made of | No darts app; unrelated "Bristle Health"; a US "BRISTLE" trademark filing exists (class unknown) | bristle.app/.org/.io in use; bristledarts.app/.org free | Good fallback. |

Rejected after checking: Sisal (Italian gambling company, plus a Steam darts game), Throwline (existing darts app), Chalker (several darts scorer apps), Outshot (existing darts trainer), FlightDeck (existing darts project), Element 74 (a Datadart dart model), SpiderWire (fishing-line brand), Openboard (whiteboard software), Scheelite (tungsten ore; hard to spell, used in Final Fantasy XIV).

## 8. Recommendations

1. **Rename** before going public (my pick: Knurl).
2. **Position the project as the open platform:** open code (AGPL), open model, open data, open protocol, self-hostable. Don't compete on "free" alone.
3. **Run the detection spike first**, with the go/no-go gate above, before building the platform.
4. **Build on the DeepDarts dataset** (CC BY 4.0) and design the correction-to-dataset loop from day one.
5. **Make two-phone fusion an early feature**; it is the clearest technical edge over Lens.
6. **Reach out to OpenDartboard** (GPL-3.0, WebSocket API, same goals) about a shared event protocol.
7. **Avoid** reusing dart-sense, OpenDarts and unlicensed repositories.

## 9. Open questions for Gerrit

1. **Name:** Knurl, Steeltip, Bristle, or something else?
2. **Scope:** steel-tip boards only? (Soft-tip electronic boards like GRANBOARD already score themselves.)
3. **Online play:** in the first MVP, or local play first and online in phase 2 (my recommendation)?
4. **Hosting:** will you run a public instance (costs, moderation, GDPR for accounts and uploaded images), or only offer self-hosting at first?
5. **Model license:** accept AGPL model weights (simplest, if we train with Ultralytics), or train with an Apache-2.0 detector so the model and data can be reused by anyone, including closed apps and board makers? I lean towards the second, with the dataset under CC BY 4.0.
6. **Native apps:** is a later iOS/Android wrapper acceptable (Apple's developer fee, store review), or must it stay web-only?
7. **Test hardware:** which phones and which board/light ring can you test with during the spike?
8. **Interoperability:** do you want bridges to existing systems (for example, reading events from Autodarts boards the way community tools like darts-caller do), given the dependency on their platform and terms?
