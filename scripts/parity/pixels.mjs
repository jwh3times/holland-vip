import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** A pixel counts as changed when any channel moves by more than this, out of 255. */
const CHANNEL_TOLERANCE = 8;

/** Compares each pair of screenshots in a browser canvas, so no image library is needed. */
export async function compareScreenshotFiles(
  browser,
  names,
  baselineDirectory,
  candidateDirectory
) {
  const page = await browser.newPage();
  const results = [];
  try {
    for (const name of names) {
      let images;
      try {
        images = await Promise.all(
          [baselineDirectory, candidateDirectory].map((directory) =>
            readFile(join(directory, `${name}.png`), "base64")
          )
        );
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        // Left out of the results, which the comparison reports as not captured.
        continue;
      }
      const result = await page.evaluate(
        async ({ images, tolerance }) => {
          const [before, after] = await Promise.all(
            images.map(async (data) => {
              const response = await fetch(`data:image/png;base64,${data}`);
              return createImageBitmap(await response.blob());
            })
          );
          const width = Math.min(before.width, after.width);
          const height = Math.min(before.height, after.height);
          const rows = 1000;
          const canvas = new OffscreenCanvas(width, rows);
          const context = canvas.getContext("2d", { willReadFrequently: true });
          const read = (image, y) => {
            context.clearRect(0, 0, width, rows);
            context.drawImage(image, 0, -y);
            return context.getImageData(0, 0, width, Math.min(rows, height - y)).data;
          };
          let changed = 0;
          for (let y = 0; y < height; y += rows) {
            const [left, right] = [read(before, y), read(after, y)];
            for (let i = 0; i < left.length; i += 4) {
              const moved = [0, 1, 2, 3].some(
                (c) => Math.abs(left[i + c] - right[i + c]) > tolerance
              );
              if (moved) changed += 1;
            }
          }
          return {
            ratio: changed / (width * height),
            sameSize: before.width === after.width && before.height === after.height,
          };
        },
        { images, tolerance: CHANNEL_TOLERANCE }
      );
      results.push({ name, ...result });
    }
  } finally {
    await page.close();
  }
  return results;
}
