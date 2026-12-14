import { validateImageAsset } from "./klein.mjs";
import { InputError } from "./workflow.mjs";

export const QWEN_EDIT_MASK_CLASSES = ["ImageToMask", "JoinImageWithAlpha", "ImageCompositeMasked"];

export function compositeQwenEditMask(add, catalog, maskAsset, source, sourceImage, output) {
  const mask = validateImageAsset(maskAsset, "Mask", 1);
  if (mask.width !== source.width || mask.height !== source.height) {
    throw new InputError("The mask must match the source image size.");
  }
  const missing = QWEN_EDIT_MASK_CLASSES.filter((type) => !catalog.nodes.includes(type));
  if (missing.length) throw new InputError(`Qwen Image 2.1 masking needs these ComfyUI nodes: ${missing.join(", ")}.`);

  const maskImage = add("mask_load", "LoadImage", { image: mask.name });
  const selection = add("mask", "ImageToMask", { image: maskImage, channel: "red" });
  const destination = add("qwen_source_alpha", "JoinImageWithAlpha", { image: sourceImage, alpha: [sourceImage[0], 1] });
  return add("composite", "ImageCompositeMasked", {
    destination, source: output, mask: selection, x: 0, y: 0, resize_source: true,
  });
}
