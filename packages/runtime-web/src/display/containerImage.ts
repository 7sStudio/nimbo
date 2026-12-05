// A cell container's PNG drawn in the page, for cell.snapshot { image } while a tab holds the realm: modern-screenshot
// copies the container with its computed styles into an SVG foreignObject and draws that onto a canvas (no browser
// permission, nothing leaves the page). The first 4096 by 4096 CSS pixels are kept, then scaled down until the PNG
// fits the byte cap, as the headless realm's screenshot is.
import { domToCanvas } from "modern-screenshot";

export type ContainerImage = {
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly cropped: boolean;
};

const maxSide = 4096;
const minScale = 0.05;
const loadTimeoutMs = 5000;

const transparent = (color: string): boolean =>
  color === "" || color === "transparent" || /^rgba\(.*,\s*0\)$/u.test(color);

/** The colour the container is seen on: its own background, else the nearest ancestor's, else white. */
function backgroundOf(element: Element): string {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor;
    if (!transparent(color)) return color;
  }
  return "#ffffff";
}

/** `source`'s top-left `width` by `height`, drawn at `scale`, as base64 PNG. */
function pngOf(source: HTMLCanvasElement, width: number, height: number, scale: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas
    .getContext("2d")
    ?.drawImage(source, 0, 0, width, height, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/u, "");
  return { data, width: canvas.width, height: canvas.height };
}

/** The container's PNG within `maxBytes`; undefined when it has no box (parked out of the page's layout), "tooLarge"
 * when even a twentieth of it does not fit. */
export async function containerImage(
  container: HTMLElement,
  maxBytes: number,
): Promise<ContainerImage | "tooLarge" | undefined> {
  const box = container.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return undefined;
  const drawn = await domToCanvas(container, {
    scale: 1,
    backgroundColor: backgroundOf(container),
    timeout: loadTimeoutMs,
  });
  const width = Math.min(box.width, maxSide);
  const height = Math.min(box.height, maxSide);
  const cropped = width < box.width || height < box.height;
  let scale = 1;
  for (;;) {
    const png = pngOf(drawn, width, height, scale);
    const bytes = Math.floor((png.data.length * 3) / 4);
    if (bytes <= maxBytes) return { ...png, scale, cropped };
    if (scale <= minScale) return "tooLarge";
    scale = Math.max(minScale, scale * Math.sqrt(maxBytes / bytes) * 0.9);
  }
}
