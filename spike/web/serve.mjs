// HTTPS static server for the test page on the LAN (the camera needs a secure context).
// Usage: node serve.mjs [--port 8443] [--model path/to/model.onnx] [--samples dir]
import { createServer } from "node:https";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, createReadStream } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import selfsigned from "selfsigned";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const port = Number(arg("port", process.env.PORT ?? 8443));
const model = resolve(arg("model", process.env.KNURL_MODEL ?? "../../../knurl-work/models/knurl-darts.onnx"));
const samples = resolve(arg("samples", "../../../knurl-work/samples"));
const root = resolve("dist");

const lan = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === "IPv4" && !i.internal)
  .map((i) => i.address);

// one self-signed certificate per machine, kept in .cert/ (git-ignored)
mkdirSync(".cert", { recursive: true });
if (!existsSync(".cert/key.pem")) {
  const pems = await selfsigned.generate([{ name: "commonName", value: "knurl-spike.local" }], {
    days: 365,
    keySize: 2048,
    extensions: [
      { name: "subjectAltName", altNames: [{ type: 2, value: "localhost" }, ...lan.map((ip) => ({ type: 7, ip }))] },
    ],
  });
  writeFileSync(".cert/key.pem", pems.private);
  writeFileSync(".cert/cert.pem", pems.cert);
}

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".JPG": "image/jpeg",
  ".png": "image/png",
  ".map": "application/json",
};

/** `rel` resolved inside `dir`, or null when it would escape `dir`. */
function inside(dir, rel) {
  const file = resolve(dir, `.${sep}${rel}`);
  const r = relative(dir, file);
  return r && !r.startsWith("..") && !isAbsolute(r) ? file : null;
}

createServer({ key: readFileSync(".cert/key.pem"), cert: readFileSync(".cert/cert.pem") }, (req, res) => {
  let url;
  try {
    url = decodeURIComponent(new URL(req.url ?? "/", "https://x").pathname);
  } catch {
    res.writeHead(400).end("bad url");
    return;
  }
  let file;
  if (url === "/model.onnx") file = model;
  else if (url.startsWith("/models/")) file = inside(dirname(model), url.slice(8));
  else if (url.startsWith("/samples/")) file = inside(samples, url.slice(9));
  else file = inside(root, url === "/" ? "index.html" : url.slice(1));
  if (!file) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    // cross-origin isolation lets ONNX Runtime use multi-threaded WASM
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-cache",
  });
  createReadStream(file).pipe(res);
}).listen(port, "0.0.0.0", () => {
  console.log(`Model: ${model}${existsSync(model) ? "" : "  (MISSING)"}`);
  console.log(`Open on this PC:   https://localhost:${port}/`);
  for (const ip of lan) console.log(`Open on your phone: https://${ip}:${port}/`);
});
