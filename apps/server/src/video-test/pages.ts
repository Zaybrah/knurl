/**
 * The two pages of the test. They stand by themselves, without the app. The scripts are ES5, because the browser on an old
 * TV has to get as far as saying that it can't do this.
 */

const minutes = (ms: number) => `${Math.round(ms / 60_000)} minutes`;

const page = (title: string, style: string, body: string, script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
html, body { margin: 0; background: #111315; color: #f2f2f0; font-family: Arial, Helvetica, sans-serif; }
h1 { margin: 0 0 0.4em; line-height: 1.2; }
p { margin: 0 0 0.8em; line-height: 1.4; }
.muted { color: #a5a9ad; }
[hidden] { display: none !important; }
${style}
</style>
</head>
<body>
${body}
<script>
${SHARED}
${script}
</script>
</body>
</html>
`;

/** Both pages: how they talk to the server, and which addresses they give each other. */
const SHARED = `
var RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
function el(id) { return document.getElementById(id); }
function show(id, on) { if (on) el(id).removeAttribute("hidden"); else el(id).setAttribute("hidden", ""); }
function text(id, t) { if (el(id).textContent !== t) el(id).textContent = t; }
function seconds(ms) { return (ms / 1000).toFixed(1) + " seconds"; }
function clock(ms) { var s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + (s % 60); }
function connect(hello, onMessage, onLost) {
  var ws = new WebSocket(location.protocol.replace("http", "ws") + "//" + location.host + "/api/tv/ws");
  var timer;
  ws.onopen = function () {
    ws.send(JSON.stringify(hello));
    timer = setInterval(function () { if (ws.readyState === 1) ws.send('{"k":"ping"}'); }, 25000);
  };
  ws.onmessage = function (e) {
    var m = JSON.parse(e.data);
    // Another code can be on its way before this connection has closed.
    if (m.k === "refused") { ws.onclose = null; clearInterval(timer); ws.close(); }
    onMessage(m);
  };
  ws.onclose = function () { clearInterval(timer); onLost(); };
  return function (m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
}
// Only addresses that work inside a home are given to the other device, and only those are taken from it: someone can
// have changed its page. What is counted here holds no address.
function kindOf(address) {
  if (/^[0-9a-f-]+\\.local$/i.test(address)) return "hidden name";
  if (/^(10(\\.\\d{1,3}){3}|192\\.168(\\.\\d{1,3}){2}|172\\.(1[6-9]|2\\d|3[01])(\\.\\d{1,3}){2}|169\\.254(\\.\\d{1,3}){2})$/.test(address)) return "home IPv4";
  if (/^f[cd][0-9a-f]{2}:[0-9a-f:]+$/i.test(address)) return "home IPv6";
  return null;
}
function onlyHome(sdp, counts) {
  var out = [];
  var lines = sdp.split(/\\r\\n|\\n|\\r/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/candidate:/i.test(line)) {
      var part = line.split(" ");
      var kind = line.indexOf("a=candidate:") === 0 && (part[2] || "").toLowerCase() === "udp" && part[7] === "host" ? kindOf(part[4]) : null;
      var name = kind || "left out";
      counts[name] = (counts[name] || 0) + 1;
      if (!kind) continue;
    }
    if (/^\\s*c=/i.test(line)) line = "c=IN IP4 0.0.0.0";
    out.push(line);
  }
  return out.join("\\r\\n");
}
function gathered(pc) {
  return new Promise(function (resolve) {
    if (pc.iceGatheringState === "complete") return resolve();
    pc.onicecandidate = function (e) { if (!e.candidate) resolve(); };
    setTimeout(resolve, 2000);
  });
}
function newPeer() { return new RTC({ iceServers: [] }); }
function list(counts) {
  var out = [];
  for (var k in counts) out.push(k + " " + counts[k]);
  return out.join(", ") || "none";
}
// From the browser's own figures, only these: no addresses.
function figures(pc, want) {
  if (!pc || !pc.getStats) return Promise.resolve([]);
  return pc.getStats().then(function (stats) {
    var out = [];
    var kinds = {};
    var codecs = {};
    stats.forEach(function (s) {
      if (s.type === "local-candidate" || s.type === "remote-candidate") kinds[s.id] = s.candidateType + " " + s.protocol;
      if (s.type === "codec") codecs[s.id] = s.mimeType;
    });
    stats.forEach(function (s) {
      if (s.type === "candidate-pair" && s.state === "succeeded" && s.nominated)
        out.push("connection: " + kinds[s.localCandidateId] + " to " + kinds[s.remoteCandidateId] + ", " + Math.round((s.currentRoundTripTime || 0) * 1000) + " ms back and forth");
      if (s.type === want && (s.kind || s.mediaType) === "video") {
        out.push("video: " + (codecs[s.codecId] || "unknown") + ", " + (s.frameWidth || "?") + " x " + (s.frameHeight || "?") + ", " + (s.framesPerSecond || 0) + " a second");
        if (s.framesEncoded) out.push("made: " + s.framesEncoded + " pictures, " + ((s.totalEncodeTime || 0) * 1000 / s.framesEncoded).toFixed(1) + " ms each, " + (s.encoderImplementation || "encoder unknown") + ", limited by " + (s.qualityLimitationReason || "unknown"));
        if (s.framesDecoded) out.push("shown: " + s.framesDecoded + " pictures, " + (s.framesDropped || 0) + " dropped, " + (s.packetsLost || 0) + " packets lost, " + (s.decoderImplementation || "decoder unknown"));
      }
    });
    return out;
  }, function () { return ["no figures from this browser"]; });
}
`;

const NOT_REACHED =
  "The phone and this TV can't reach each other. Are both on the same Wi-Fi? It doesn't work when one of them is on a guest network, on mobile data or on a second router, or when the phone uses a VPN.";

export const tvPage = (lastsMs: number) =>
  page(
    "Video test: TV",
    `body { padding: 3vh 4vw; font-size: 2.6vh; }
h1 { font-size: 5vh; }
#code { font-size: 14vh; font-weight: bold; letter-spacing: 0.06em; margin: 0; }
#qr { float: left; width: 46vh; height: 46vh; margin: 0 5vw 2vh 0; background: #fff; }
#qr svg { width: 100%; height: 100%; display: block; }
#video { display: block; height: 72vh; max-width: 92vw; background: #000; margin-bottom: 2vh; }
#browser { clear: both; font-size: 2vh; }`,
    `<div id="waiting">
<h1 id="title">Video test</h1>
<p id="line">One moment...</p>
<div id="qr" hidden></div>
<p id="code"></p>
<p id="how" hidden>Scan this with your phone, or open <b id="address"></b> on it and type the code.</p>
</div>
<div id="playing" hidden>
<video id="video" muted autoplay playsinline></video>
<h1 id="result"></h1>
<p id="why"></p>
</div>
<p id="browser" class="muted"></p>`,
    `
function browser() { return "Browser: " + navigator.userAgent; }
function cant(why) {
  show("waiting", true); show("playing", false); show("qr", false); show("how", false);
  text("title", "This TV can't show live video.");
  text("line", why); text("code", ""); text("browser", browser());
}
var NOT_REACHED = ${JSON.stringify(NOT_REACHED)};
var send, pc = null, video = el("video"), over = false;
var from = 0, first = 0, last = -1, lastMoved = 0, stopped = false, counts = {}, events = [], told = "";

function note(what) { events.push(clock(new Date() - from) + " " + what); }
function tell(result, why, extra) {
  // No black box where there is no picture.
  video.style.display = extra.ok ? "block" : "none";
  text("result", result); text("why", why);
  var m = { k: "state", result: result, why: why };
  for (var k in extra) m[k] = extra[k];
  var now = JSON.stringify(m);
  if (now !== told) { told = now; send(m); setTimeout(details, 1000); }
}
function drop() {
  if (pc) { try { pc.close(); } catch (e) {} pc = null; }
  try { video.srcObject = null; } catch (e) {}
}
function wait(line) {
  drop();
  show("playing", false); show("waiting", true);
  text("title", "Video test"); text("line", line);
}
function play(stream) {
  try { video.srcObject = stream; } catch (e) { video.src = URL.createObjectURL(stream); }
  var p = video.play();
  if (p && p["catch"]) p["catch"](function (e) { note("play: " + e.name); });
}
function start(offer) {
  drop();
  from = +new Date(); first = 0; last = -1; stopped = false; counts = {}; events = []; told = "";
  show("waiting", false); show("playing", true);
  tell("Connecting...", "", {});
  var mine = pc = newPeer();
  mine.ontrack = function (e) { note("video announced"); play(e.streams[0]); };
  if (!("ontrack" in RTC.prototype)) mine.onaddstream = function (e) { note("video announced"); play(e.stream); };
  mine.oniceconnectionstatechange = function () { note("connection " + mine.iceConnectionState); };
  mine.setRemoteDescription({ type: "offer", sdp: onlyHome(offer, {}) }).then(function () {
    return mine.createAnswer();
  }).then(function (answer) {
    return mine.setLocalDescription(answer);
  }).then(function () {
    return gathered(mine);
  }).then(function () {
    if (pc === mine) send({ k: "answer", sdp: onlyHome(mine.localDescription.sdp, counts) });
  })["catch"](function (e) {
    note("error " + e.name);
    if (pc === mine) tell("No picture.", "This TV's browser stopped with an error: " + e.name + ".", { failed: true });
  });
}
// The video's own clock runs on while the picture is frozen, so count the pictures, where the browser does.
function shownSoFar() {
  var q = video.getVideoPlaybackQuality && video.getVideoPlaybackQuality();
  return (q && q.totalVideoFrames) || video.webkitDecodedFrameCount || video.currentTime;
}
function look() {
  if (!pc || over) return;
  var now = +new Date();
  if (video.videoWidth > 0 && shownSoFar() !== last) {
    last = shownSoFar(); lastMoved = now;
    if (!first) { first = now - from; note("first picture"); }
    if (stopped) { stopped = false; note("picture again"); }
  }
  if (first && now - lastMoved > 3000) {
    if (!stopped) { stopped = true; note("picture stopped"); }
    return tell("The picture stopped.", "It was there for " + clock(lastMoved - from - first) + ".", { failed: true });
  }
  if (first) return tell("There is a picture, after " + seconds(first) + ".", "It has been there for " + clock(Math.floor((now - from - first) / 30000) * 30000) + ".", { ok: true });
  if (now - from < 15000) return;
  var linked = pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed";
  tell("No picture after 15 seconds.", linked ? "The phone and this TV are connected, but this TV doesn't show the picture." : NOT_REACHED, { failed: true });
}
function details() {
  if (!pc) return;
  figures(pc, "inbound-rtp").then(function (lines) {
    send({ k: "details", text: ["TV", browser(), "addresses given: " + list(counts), "connection: " + (pc ? pc.iceConnectionState : "closed")].concat(lines, events).join("\\n").slice(0, 6000) });
  });
}
function run() {
  if (!window.WebSocket || !window.Promise || !window.JSON || !Array.prototype.forEach || !RTC || !RTC.prototype || !RTC.prototype.createAnswer)
    return cant("Its browser is too old, or it leaves this out. A laptop on the TV would work.");
  text("browser", browser());
  send = connect({ k: "hello", role: "tv", origin: location.protocol + "//" + location.host }, function (m) {
    if (m.k === "code") {
      text("title", "Video test"); text("line", "This shows whether your phone's camera can be on this TV. The code works for ${minutes(lastsMs)}.");
      text("code", m.code); text("address", location.host + "/api/tv/phone");
      el("qr").innerHTML = m.qr; show("qr", true); show("how", true);
    }
    if (m.k === "refused") { text("line", "There are too many tests at the moment. Close other test pages, or try again in a few minutes."); over = true; }
    if (m.k === "phone-here") text("line", "Your phone is here. Press Start on it.");
    if (m.k === "phone-gone" || m.k === "bye") wait("Your phone has stopped. You can use the same code again.");
    if (m.k === "offer") start(m.sdp);
    if (m.k === "over") {
      over = true; wait("The test has ended. It takes ${minutes(lastsMs)} at most. Reload this page to start again.");
      text("code", ""); show("qr", false); show("how", false);
    }
  }, function () {
    if (over) return;
    over = true; wait("The connection to the server was lost. Reload this page.");
    text("code", ""); show("qr", false); show("how", false);
  });
  setInterval(look, 250);
  setInterval(details, 15000);
}
run();
`,
  );

export const phonePage = (lastsMs: number) =>
  page(
    "Video test: phone",
    `body { padding: 16px; font-size: 17px; max-width: 520px; margin: 0 auto; }
h1 { font-size: 26px; }
button, input { font: inherit; font-weight: bold; min-height: 52px; width: 100%; box-sizing: border-box; border-radius: 10px; border: 0; margin-bottom: 12px; padding: 0 16px; }
button { background: #26292d; color: #f2f2f0; }
#start { background: #e5a443; color: #15120c; }
input { background: #1a1d20; color: #f2f2f0; text-transform: uppercase; border: 1px solid #6d7278; }
#preview { width: 180px; height: 180px; border-radius: 10px; display: block; margin-bottom: 12px; background: #000; }
#result { font-size: 21px; font-weight: bold; }
textarea { width: 100%; box-sizing: border-box; height: 150px; background: #1a1d20; color: #a5a9ad; border: 0; border-radius: 10px; font: 12px monospace; padding: 10px; }`,
    `<h1>Video test</h1>
<div id="ask" hidden>
<label for="typed">The code on the TV</label>
<input id="typed" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false">
<button id="go" type="button">Continue</button>
</div>
<p id="line">One moment...</p>
<div id="ready" hidden>
<p><b>The TV will show what this phone's camera sees.</b> The picture goes straight to that TV and nowhere else: not to the server, and nothing is saved. There is no sound.</p>
<p>Anyone who is in view can be seen on that TV. It stops when you press Stop or close this page, and after ${minutes(lastsMs)} at the latest.</p>
<button id="start" type="button">Start the camera</button>
</div>
<div id="running" hidden>
<canvas id="preview" width="720" height="720" aria-label="What the TV gets"></canvas>
<p id="result" role="status"></p>
<p id="why"></p>
<p class="muted">Keep this page open and the screen on.</p>
<button id="stop" type="button">Stop</button>
<button id="again" type="button" hidden>Try again</button>
<button id="copy" type="button">Copy the technical details</button>
<p class="muted">No addresses are in them.</p>
<textarea id="details" readonly aria-label="Technical details"></textarea>
</div>`,
    `
var code = location.hash.slice(1).toUpperCase().replace(/[^A-Z0-9]/g, "");
var send = null, pc = null, camera = null, timer = null, frames = null, video = null, over = false;
var attempt = 0, lock = null;
var from = 0, counts = {}, answered = false, tvDetails = "", ownDetails = "", tvSays = null, shownSince = 0, events = [], direct = false;

function note(what) { events.push(clock(new Date() - from) + " " + what); }
function end(line) {
  over = true; stop(false);
  show("ready", false); show("running", false); show("ask", false); text("line", line);
}
// The TV only tells every half minute how long the picture has been there.
function whatTvSays() { return tvSays.ok ? tvSays.result + " It has been there for " + clock(new Date() - shownSince) + "." : tvSays.result + " " + tvSays.why; }
function result(r, why, failed) { text("result", r); text("why", why); show("again", !!failed); }
function release(stream) { stream.getTracks().forEach(function (t) { t.stop(); }); }
function stop(tell) {
  // A camera that is still starting belongs to an attempt that is over.
  attempt++;
  if (lock) { lock.release()["catch"](function () {}); lock = null; }
  if (tell && send) send({ k: "bye" });
  if (pc) { pc.close(); pc = null; }
  if (camera) { release(camera); camera = null; }
  clearInterval(frames); clearInterval(timer);
}
// The square in the middle, as large as Knurl would send it.
function square() {
  var canvas = el("preview");
  var c = canvas.getContext("2d");
  frames = setInterval(function () {
    var side = Math.min(video.videoWidth, video.videoHeight);
    if (side) c.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, 720, 720);
  }, 1000 / 15);
  direct = !canvas.captureStream;
  return direct ? camera : canvas.captureStream(15);
}
function begin() {
  var mine = ++attempt;
  show("ready", false); show("running", true); text("line", "");
  result("Starting the camera...", "", false);
  navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(function (s) {
    if (mine !== attempt) { release(s); return; }
    camera = s;
    video = document.createElement("video");
    video.muted = true; video.setAttribute("playsinline", ""); video.srcObject = s;
    return video.play();
  }).then(function () {
    if (mine !== attempt) return;
    try {
      navigator.wakeLock.request("screen").then(function (l) { if (mine === attempt) lock = l; else l.release(); }, function () {});
    } catch (e) {}
    offer(square());
  })["catch"](function (e) {
    if (mine !== attempt) return;
    stop(false);
    result("The camera didn't start.", e.name === "NotAllowedError" ? "This page isn't allowed to use it. Allow the camera for this site in your browser, and try again." : "The browser says: " + e.name + ".", true);
  });
}
function offer(stream) {
  from = +new Date(); counts = {}; answered = false; tvSays = null; shownSince = 0; tvDetails = ""; events = [];
  result("Connecting to the TV...", "", false);
  var mine = pc = newPeer();
  mine.oniceconnectionstatechange = function () { note("connection " + mine.iceConnectionState); };
  mine.addTrack(stream.getVideoTracks()[0], stream);
  mine.createOffer().then(function (o) { return mine.setLocalDescription(o); }).then(function () { return gathered(mine); }).then(function () {
    note("offer sent");
    if (pc === mine) send({ k: "offer", sdp: onlyHome(mine.localDescription.sdp, counts) });
  })["catch"](function (e) { if (pc === mine) result("No picture.", "This phone's browser stopped with an error: " + e.name + ".", true); });
  clearInterval(timer);
  timer = setInterval(watch, 1000);
}
function watch() {
  if (!pc) return;
  if (tvSays && tvSays.ok) text("why", whatTvSays());
  if (!answered && new Date() - from > 8000) result("The TV doesn't answer.", "Is the test page still open there?", true);
  figures(pc, "outbound-rtp").then(function (lines) {
    if (!pc) return;
    ownDetails = ["Phone", "Browser: " + navigator.userAgent, "sends: " + (direct ? "the camera itself" : "a square of 720 x 720"), "addresses given: " + list(counts), "connection: " + pc.iceConnectionState].concat(lines, events).join("\\n");
    var all = "Knurl video test\\n" + (tvSays ? whatTvSays() : "No news from the TV") + "\\n\\n" + ownDetails + "\\n\\n" + (tvDetails || "TV: no details yet");
    if (el("details").value !== all) el("details").value = all;
  });
}
function join() {
  show("ask", false);
  text("line", "Looking for the TV with code " + code + "...");
  send = connect({ k: "hello", role: "phone", code: code }, function (m) {
    if (m.k === "joined") {
      text("line", "Found the TV with code " + code + "."); show("ready", true);
      setTimeout(function () { if (!over) end("The test ended after ${minutes(lastsMs)}."); }, ${lastsMs});
    }
    if (m.k === "refused") {
      over = true; send = null;
      text("line", m.why === "taken" ? "Another phone is already using this code." : m.why === "later" ? "Too many tries. Wait a minute and try again." : "There is no TV with this code. Codes stop working after ${minutes(lastsMs)}. Look at the TV and try again.");
      code = ""; show("ask", true);
    }
    if (m.k === "answer" && pc) {
      answered = true; note("answer from the TV");
      pc.setRemoteDescription({ type: "answer", sdp: onlyHome(m.sdp, {}) })["catch"](function (e) { note("error " + e.name); });
    }
    if (m.k === "state") {
      if (!m.ok) shownSince = 0; else if (!shownSince) shownSince = +new Date();
      tvSays = m;
      if (pc) result(m.ok ? "The TV shows the picture." : m.result, m.ok ? whatTvSays() : m.why, m.failed);
    }
    if (m.k === "details") tvDetails = m.text;
    if (m.k === "tv-gone") end("The TV has closed the test page.");
    if (m.k === "over") end("The test has ended. It takes ${minutes(lastsMs)} at most.");
  }, function () { if (!over) end("The connection to the server was lost. Reload this page."); });
}
function typed() {
  code = el("typed").value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length === 6) { over = false; join(); }
}
el("start").onclick = begin;
el("stop").onclick = function () { stop(true); show("running", false); show("ready", true); };
el("again").onclick = function () { stop(true); begin(); };
el("go").onclick = typed;
el("typed").onkeydown = function (e) { if (e.keyCode === 13) typed(); };
el("copy").onclick = function () {
  var done = function () { text("copy", "Copied"); setTimeout(function () { text("copy", "Copy the technical details"); }, 2000); };
  var byHand = function () { el("details").select(); if (document.execCommand("copy")) done(); };
  if (navigator.clipboard) navigator.clipboard.writeText(el("details").value).then(done, byHand); else byHand();
};
window.addEventListener("hashchange", function () { location.reload(); });
if (!RTC) text("line", "This phone's browser can't send live video.");
else if (!window.isSecureContext || !navigator.mediaDevices) text("line", "The camera only works on an address that starts with https.");
else if (code.length === 6) join();
else { text("line", "Open /api/tv on the TV first. It shows a code."); show("ask", true); }
`,
  );
