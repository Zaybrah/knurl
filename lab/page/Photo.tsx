import type { Point } from "@knurl/detector-onnx";
import { useRef } from "react";
import type { Crop, Mark } from "../src/places";
import { photoUrl } from "./api";
import { useImage, useSize } from "./hooks";
import { MarkSign } from "./signs";

/** A photo, or a part of it, with what was thrown and what the models saw in it. */
export function Photo({
  sha256,
  file,
  label,
  crop,
  marks,
  wires,
  onChoose,
}: {
  sha256: string;
  file: string;
  label: string;
  /** Null: all of it. */
  crop: Crop | null;
  marks: Mark[];
  /** For each model the lines that it goes by, or none. */
  wires: Point[][][];
  onChoose?: (row: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useSize(ref);
  const src = photoUrl(sha256);
  const image = useImage(src);
  if (image === "gone")
    return (
      <div className="photo photo--gone" ref={ref}>
        <p>
          This photo isn't in the folder any more.
          <br />
          {file}
        </p>
      </div>
    );
  const part = crop
    ? { x: crop.x, y: crop.y, width: crop.size, height: crop.size }
    : { x: 0, y: 0, width: image?.width ?? 1, height: image?.height ?? 1 };
  /** Pixels of the photo in one on the screen. */
  const scale = 1 / Math.min(shown.width / part.width, shown.height / part.height);
  return (
    <div className="photo" ref={ref}>
      {image && shown.width > 0 && (
        <svg viewBox={`${part.x} ${part.y} ${part.width} ${part.height}`} role="img" aria-label={label}>
          <image href={src} width={image.width} height={image.height} />
          {wires.map((lines, m) => (
            <g key={m} className={`wires is-${m}`}>
              {lines.map((line, i) => (
                <polyline key={i} points={line.map((p) => `${p.x},${p.y}`).join(" ")} />
              ))}
            </g>
          ))}
          {marks.map(
            (mark, i) =>
              mark.photo && (
                <g
                  key={i}
                  transform={`translate(${mark.photo.x} ${mark.photo.y}) scale(${scale})`}
                  onClick={onChoose && (() => onChoose(mark.row))}
                >
                  {onChoose && <circle className="mark__press" r={20} />}
                  <MarkSign {...mark} {...(mark.who === "thrown" && { label: mark.row + 1 })} />
                </g>
              ),
          )}
        </svg>
      )}
    </div>
  );
}
