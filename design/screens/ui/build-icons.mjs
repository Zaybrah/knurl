import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const map = {};
for (const f of readdirSync(dir).filter((f) => f.startsWith("ui-") && f.endsWith(".svg"))) {
  let s = readFileSync(join(dir, f), "utf8").trim();
  s = s.replace(/\s(class|role|aria-label)="[^"]*"/g, "").replace("<svg", '<svg aria-hidden="true" focusable="false"');
  map[f.slice(3, -4)] = s;
}
const js = `/* Lucide icons (ISC licence), inlined for the mockups. Generated from icons/ by build-icons.mjs. */
window.KNURL_ICONS = ${JSON.stringify(map)};
document.querySelectorAll("[data-icon]").forEach((el) => { el.innerHTML = window.KNURL_ICONS[el.dataset.icon] || ""; });
`;
writeFileSync(join(dir, "..", "icons.js"), js);
console.log(Object.keys(map).join(" "));
