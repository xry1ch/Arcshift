import { test } from "node:test";
import assert from "node:assert/strict";
import { openImage, isImageFile, MAX_INPUT_BYTES } from "../public/image-input.js";

test("image input accepts missing or generic MIME metadata when the image decodes", async () => {
  for (const type of ["", "application/octet-stream", "image/png"]) {
    const file = new File(["image bytes"], "photo.png", { type });
    const bitmap = { width: 1440, height: 1920 };
    const result = await openImage(file, { bitmap: async (input) => { assert.equal(input, file); return bitmap; }, convert: () => { throw new Error("No conversion expected"); } });
    assert.equal(result.blob, file); assert.equal(result.bitmap, bitmap);
  }
});
test("HEIF content with missing type and extension is converted locally after native decoding fails", async () => {
  const header = new Uint8Array(24); new DataView(header.buffer).setUint32(0, 24);
  header.set(new TextEncoder().encode("ftypheic"), 4);
  const file = new File([header], "camera-photo"), png = new Blob(["converted pixels"], { type: "image/png" });
  let conversions = 0;
  const result = await openImage(file, { bitmap: async (input) => { if (input === file) throw new Error("Unsupported native codec"); return { width: 1440, height: 1920 }; }, convert: async (input) => { conversions++; assert.equal(input, file); return png; } });
  assert.equal(conversions, 1); assert.equal(result.blob, png); assert.equal(result.bitmap.height, 1920);
});
test("only an actually oversized file produces the 40 MB error", async () => {
  await assert.rejects(openImage({ size: MAX_INPUT_BYTES + 1 }), /40 MB/);
  await assert.rejects(openImage(new File([], "empty.png")), /empty/);
  const bitmap = async () => { throw new Error("Cannot decode"); };
  await assert.rejects(openImage(new File(["broken"], "photo.heic"), { bitmap, convert: async () => { throw new Error("Bad HEIC"); } }), (error) => /HEIC\/HEIF/.test(error.message) && !/40 MB/.test(error.message));
  await assert.rejects(openImage(new File(["not an image"], "file.txt"), { bitmap }), (error) => /decode this image/.test(error.message) && !/40 MB/.test(error.message));
});
test("clipboard image recognition includes HEIC and images without a MIME type", () => {
  assert.equal(isImageFile({ name: "PHOTO.HEIC", type: "" }), true);
  assert.equal(isImageFile({ name: "photo.jpeg", type: "application/octet-stream" }), true);
  assert.equal(isImageFile({ name: "", type: "image/png" }), true);
  assert.equal(isImageFile({ name: "document.pdf", type: "application/pdf" }), false);
});
