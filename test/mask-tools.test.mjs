import { test } from "node:test";
import assert from "node:assert/strict";
import { processingSize, growAlpha, maskRegion, maskSignature } from "../public/mask-tools.js";

test("mask reuse follows the source, description and SAM model while keeping manual edge adjustments", () => {
  const settings = { maskTarget: "dress", maskModel: "sam3", maskMargin: 8, maskFeather: 8, processingMP: 2 };
  const original = maskSignature(settings, "source-1");
  assert.equal(maskSignature({ ...settings, maskTarget: " dress ", maskMargin: 12, maskFeather: 6, processingMP: 1 }, "source-1"), original);
  assert.notEqual(maskSignature({ ...settings, maskTarget: "jacket" }, "source-1"), original);
  assert.notEqual(maskSignature({ ...settings, maskModel: "other-sam" }, "source-1"), original);
  assert.notEqual(maskSignature(settings, "source-2"), original);
});

test("processing size only reduces, preserves orientation and aligns Klein's grid", () => {
  assert.deepEqual(processingSize(640, 960, 2), { width: 640, height: 960 });
  const size = processingSize(4000, 6000, 2);
  assert.ok(size.width * size.height <= 2_000_000);
  assert.ok(size.height > size.width && size.width % 16 === 0 && size.height % 16 === 0);
  assert.deepEqual(processingSize(3072, 2304, 16, 1, 2048), { width: 2048, height: 1536 });
  assert.deepEqual(processingSize(1536, 2048, 16, 1, 2048), { width: 1536, height: 2048 });
  assert.throws(() => processingSize(8000, 8000, 0), /smaller/);
});
test("mask expansion matches the maximum of each clipped neighborhood", () => {
  const width = 7, height = 5;
  const alpha = Uint8ClampedArray.from({ length: width * height }, (_, i) => (i * 47) % 256);
  for (const radius of [0, 1, 2, 8]) {
    const expanded = growAlpha(alpha, width, height, radius);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let expected = 0;
      for (let j = Math.max(0, y - radius); j <= Math.min(height - 1, y + radius); j++) for (let i = Math.max(0, x - radius); i <= Math.min(width - 1, x + radius); i++) expected = Math.max(expected, alpha[j * width + i]);
      assert.equal(expanded[y * width + x], expected);
    }
  }
});
test("mask regions contain every selected pixel and context without leaving the image", () => {
  const alpha = new Uint8ClampedArray(640 * 960);
  assert.equal(maskRegion(alpha, 640, 960), null);
  alpha[400 * 640 + 300] = 255;
  assert.deepEqual(maskRegion(alpha, 640, 960), { x: 256, y: 368, width: 80, height: 80 });
  alpha[0] = 255; alpha[alpha.length - 1] = 255;
  assert.deepEqual(maskRegion(alpha, 640, 960), { x: 0, y: 0, width: 640, height: 960 });
});
