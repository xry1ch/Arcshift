export function maskSignature(settings, sourceId) {
  return JSON.stringify([sourceId, settings.maskTarget?.trim() || "", settings.maskModel || ""]);
}

export function boundedImageSize(width, height, maxLongEdge, maxShortEdge) {
  const scale = Math.min(1, maxLongEdge / Math.max(width, height), maxShortEdge / Math.min(width, height));
  return { width: Math.max(16, Math.floor(width * scale)), height: Math.max(16, Math.floor(height * scale)) };
}

export function processingSize(width, height, megapixels, alignment = 16, maxSide = Infinity) {
  if (width < 16 || height < 16 || width > 16384 || height > 16384) throw new Error("Use an image between 16 and 16384 pixels per side.");
  const areaScale = megapixels ? Math.sqrt(megapixels * 1_000_000 / (width * height)) : 1;
  const factor = Math.min(1, areaScale, maxSide / Math.max(width, height));
  const align = (side) => Math.max(16, Math.floor(side * factor / alignment) * alignment);
  const size = { width: align(width), height: align(height) };
  if (size.width * size.height > 16_000_000) throw new Error("Choose a smaller processing size for this image.");
  return size;
}

// A separable maximum filter expands the selection in linear time.
export function growAlpha(alpha, width, height, radius) {
  if (!radius) return alpha.slice();
  function pass(input, vertical) {
    const result = new Uint8ClampedArray(input.length), length = vertical ? height : width, lines = vertical ? width : height;
    const queue = new Int32Array(length);
    const at = (line, i) => vertical ? i * width + line : line * width + i;
    for (let line = 0; line < lines; line++) {
      let head = 0, tail = 0;
      for (let i = 0; i < length + radius; i++) {
        if (i < length) {
          while (tail > head && input[at(line, queue[tail - 1])] <= input[at(line, i)]) tail--;
          queue[tail++] = i;
        }
        while (tail > head && queue[head] < i - 2 * radius) head++;
        if (i >= radius) result[at(line, i - radius)] = input[at(line, queue[head])];
      }
    }
    return result;
  }
  return pass(pass(alpha, false), true);
}

export function maskRegion(alpha, width, height) {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x]) {
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  if (right < 0) return null;
  const padding = Math.max(32, Math.ceil(Math.max(right - left + 1, bottom - top + 1) * 0.2));
  const x = Math.max(0, Math.floor((left - padding) / 16) * 16), y = Math.max(0, Math.floor((top - padding) / 16) * 16);
  const endX = Math.min(width, Math.ceil((right + 1 + padding) / 16) * 16), endY = Math.min(height, Math.ceil((bottom + 1 + padding) / 16) * 16);
  return { x, y, width: endX - x, height: endY - y };
}
