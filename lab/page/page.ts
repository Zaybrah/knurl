/** Plain on purpose: only what is needed to let a model look and to read the figures. */
import type { Comparison, Result, SavedTurn, Share } from "../src/result";
import type { Known } from "../src/lab";
import type { LabInfo } from "../src/server";
import { asKnown } from "../src/words";
import { look, type Looked, ok } from "./look";

type Model = LabInfo["models"][number];

const CAUSES = {
  missed: "Missed",
  "wrong-segment": "Wrong segment",
  hidden: "Tip hidden",
  "no-board": "Board not found",
} as const;
/** Before that the time that is left is a guess. */
const PHOTOS_TO_GUESS = 20;

const byId = (id: string) => document.getElementById(id)!;
const main = byId("main");
const [setChoice, first, second] = ["set", "first", "second"].map((id) => byId(id) as HTMLSelectElement) as [
  HTMLSelectElement,
  HTMLSelectElement,
  HTMLSelectElement,
];
let lab: LabInfo;
/** Goes up with each choice: an answer that comes after a newer one is thrown away. */
let shown = 0;
let looking = false;

function make(tag: string, ...children: (Node | string)[]): HTMLElement {
  const element = document.createElement(tag);
  element.append(...children);
  return element;
}

const button = (text: string, press: () => void): HTMLElement => {
  const b = make("button", text);
  b.addEventListener("click", press);
  return b;
};

const get = async <T>(path: string, query: Record<string, string> = {}): Promise<T> =>
  (await (await ok(fetch(`${path}?${new URLSearchParams(query)}`))).json()) as T;

const percent = (n: number) => Math.round(100 * n);
const inWords = ({ right, of, margin }: Share) =>
  of === 0
    ? "None"
    : `${right} of ${of} (${percent(right / of)}%, between ${percent(margin.from)} and ${percent(margin.to)}%)`;

async function show(): Promise<void> {
  const mine = ++shown;
  const set = lab.sets.find((s) => s.name === setChoice.value);
  if (!set) return main.replaceChildren("There are no photos in settings.json.");
  if ("refused" in set) return main.replaceChildren(make("h2", "Not opened"), make("p", set.refused));
  const chosen = [first.value, second.value].filter((m, i, all) => m && all.indexOf(m) === i);
  const models = chosen.map((m) => lab.models.find((l) => l.sha256 === m)!);
  if (models.length === 0) return main.replaceChildren("There is no model in settings.json.");
  const parts: (Node | string)[] = [];
  const results: { model: Model; result: Result }[] = [];
  for (const model of models) {
    const { all, left } = await get<{ all: string[]; left: string[] }>("/api/pictures", {
      set: set.name,
      model: model.sha256,
    });
    if (left.length === 0)
      results.push({ model, result: await get("/api/result", { set: set.name, model: model.sha256 }) });
    else {
      const seen = all.length - left.length;
      const said = seen
        ? `${model.name} has seen ${seen} of ${all.length} photos.`
        : `${model.name} hasn't looked at these photos yet.`;
      parts.push(
        make("p", said),
        button(seen ? "Go on" : "Let it look", () => void start(model, left)),
      );
    }
  }
  if (results.length === 2) {
    const [a, b] = results.map((r) => r.model.sha256) as [string, string];
    const c = await get<Comparison & { title: string; reason: string }>("/api/comparison", {
      set: set.name,
      first: a,
      second: b,
    });
    parts.unshift(make("h2", c.title), make("p", c.reason));
  }
  if (set.boardIsKnown)
    parts.push(
      make("p", make("strong", "These figures come out too high."), " The models were trained on these boards."),
    );
  if (set.note) parts.push(make("p", set.note));
  if (results.length > 0) parts.push(figures(results, set.known), ...results.map(wrongTurns), ...results.map(again));
  if (mine === shown && !looking) main.replaceChildren(...parts);
}

function figures(results: { model: Model; result: Result }[], known: Known | undefined): HTMLElement {
  const row = (name: string, value: (r: Result) => string | number) =>
    make("tr", make("th", name), ...results.map(({ result }) => make("td", String(value(result)))));
  return make(
    "table",
    make("tr", make("th"), ...results.map(({ model }) => make("th", model.name))),
    row("Turns right", (r) => inWords(r.totals.turns)),
    row("Strictly", (r) => `${r.totals.exactTurns} of ${r.totals.turns.of}`),
    row("Darts right", (r) => inWords(r.totals.darts)),
    row("Strictly", (r) => `${r.totals.exactDarts} of ${r.totals.darts.of}`),
    ...Object.entries(CAUSES).map(([cause, name]) => row(name, (r) => r.totals.causes[cause as keyof typeof CAUSES])),
    row("Isn't there", (r) => r.totals.extra),
    row("Without a usable photo", (r) => r.withoutPicture.length),
    ...(known
      ? [
          make(
            "tr",
            make("th", "Same as before"),
            ...results.map(({ model, result }) => make("td", asKnown(result.totals, known[model.name]))),
          ),
        ]
      : []),
    row("Ran on", (r) => [...new Set(r.turns.map((t) => t.seen.backend))].join(" and ")),
  );
}

function wrongTurns({ model, result }: { model: Model; result: Result }): HTMLElement {
  const wrong = result.turns.filter((t) => !t.right);
  const list = make("ul", ...wrong.map((t) => make("li", `${t.id}: ${mistakes(t)}`)));
  return make("details", make("summary", `Wrong turns of ${model.name}: ${wrong.length}`), list);
}

function mistakes({ darts, extra, seen }: SavedTurn): string {
  const tip = (i: number) => `${seen.tips[i]!.segment} (${seen.tips[i]!.confidence.toFixed(2)})`;
  const wrong = darts.flatMap(({ thrown, cause, saw, uncounted }) => {
    if (!cause) return [];
    const near = saw ?? uncounted;
    const what = near ? `, ${saw ? "counted" : "not counted"} ${tip(near.tip)}, ${near.off.toFixed(0)} mm off` : "";
    return [`${thrown.segment} ${CAUSES[cause].toLowerCase()}${what}`];
  });
  return [...wrong, ...extra.map((i) => `${tip(i)} isn't there`)].join("; ");
}

function again({ model, result }: { model: Model; result: Result }): HTMLElement {
  const press = async () => {
    const { all } = await get<{ all: string[] }>("/api/pictures", { set: result.source.name, model: model.sha256 });
    await start(model, all, ({ seen, different }) =>
      different
        ? `${model.name} saw something else in ${different} of ${seen} photos. The first look stays.`
        : `${model.name} saw exactly the same again in ${seen} photos.`,
    );
  };
  return button(`Let ${model.name} look again, to check that it sees the same`, () => void press().catch(failed));
}

async function start(model: Model, pictures: string[], says?: (done: Looked) => string): Promise<void> {
  if (looking) return;
  looking = true;
  let stop = false;
  const status = make("p", `Loading ${model.name}`);
  const choices = [setChoice, first, second];
  for (const c of choices) c.disabled = true;
  main.replaceChildren(
    status,
    button("Stop", () => (stop = true)),
  );
  const began = performance.now();
  let end: HTMLElement | null = null;
  try {
    const done = await look(model.sha256, pictures, ({ seen }) => {
      const minutes = Math.ceil((((performance.now() - began) / seen) * (pictures.length - seen)) / 60_000);
      const left = seen < PHOTOS_TO_GUESS ? "" : ` About ${minutes} ${minutes === 1 ? "minute" : "minutes"} left.`;
      status.textContent = `${model.name} is looking: ${seen} of ${pictures.length} photos.${left}`;
      return !stop;
    });
    if (says) end = make("p", says(done));
  } catch (e) {
    end = make("p", `${model.name} couldn't go on: ${(e as Error).message}`);
  }
  looking = false;
  for (const c of choices) c.disabled = false;
  await show();
  if (end) main.prepend(end);
}

const failed = (e: unknown) => main.replaceChildren(`Something went wrong: ${(e as Error).message}`);

try {
  lab = await get<LabInfo>("/api/lab");
  const option = (value: string, text: string) => new Option(text, value);
  setChoice.append(...lab.sets.map((s) => option(s.name, "refused" in s ? `${s.name} (not opened)` : s.name)));
  first.append(...lab.models.map((m) => option(m.sha256, m.name)));
  second.append(option("", "No second model"), ...lab.models.map((m) => option(m.sha256, m.name)));
  if (lab.models[1]) second.value = lab.models[1].sha256;
  for (const c of [setChoice, first, second]) c.addEventListener("change", () => void show().catch(failed));
  await show();
} catch (e) {
  failed(e);
}
