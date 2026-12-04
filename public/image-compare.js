function imageReady(image) {
  return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && image.currentSrc === image.src;
}

function imageBounds(image, contain) {
  const { left, top, width, height } = image.getBoundingClientRect();
  if (!contain) return { left, top, width, height };
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const paintedWidth = image.naturalWidth * scale, paintedHeight = image.naturalHeight * scale;
  return {
    left: left + (width - paintedWidth) / 2,
    top: top + (height - paintedHeight) / 2,
    width: paintedWidth,
    height: paintedHeight,
  };
}

export function createImageComparison({ previewImage, previewCanvas, largeImage, viewerViewport, overlays }) {
  const views = overlays.map((overlay, index) => ({
    overlay,
    before: overlay.querySelector(".comparison-before"),
    range: overlay.querySelector(".comparison-range"),
    handle: overlay.querySelector(".comparison-handle"),
    image: index === 0 ? previewImage : largeImage,
    surface: index === 0 ? previewCanvas : viewerViewport,
    contain: index === 0,
  }));
  let source = "", enabled = false;

  function setSplit(value) {
    if (!Number.isFinite(value)) return;
    const split = Math.max(0, Math.min(100, Math.round(value)));
    for (const { overlay, range } of views) {
      range.value = split;
      overlay.style.setProperty("--compare-split", `${split}%`);
    }
  }

  function layout() {
    for (const { overlay, before, image, surface, contain } of views) {
      if (!enabled || !source || image.hidden || !imageReady(image)) {
        overlay.hidden = true;
        continue;
      }
      const bounds = imageBounds(image, contain);
      if (bounds.width <= 0 || bounds.height <= 0) {
        overlay.hidden = true;
        continue;
      }
      if (!before.hasAttribute("src")) before.src = source;
      if (!imageReady(before)) {
        overlay.hidden = true;
        continue;
      }
      const frame = surface.getBoundingClientRect();
      overlay.style.left = `${bounds.left - frame.left - surface.clientLeft + surface.scrollLeft}px`;
      overlay.style.top = `${bounds.top - frame.top - surface.clientTop + surface.scrollTop}px`;
      overlay.style.width = `${bounds.width}px`;
      overlay.style.height = `${bounds.height}px`;
      overlay.hidden = false;
    }
  }

  function update(sourceURL, show = true) {
    const next = sourceURL || "";
    if (source !== next) {
      source = next;
      for (const { overlay, before } of views) {
        overlay.hidden = true;
        before.removeAttribute("src");
      }
      setSplit(50);
    }
    enabled = show;
    layout();
  }

  const observer = new ResizeObserver(layout);
  const stop = (event) => event.stopPropagation();
  for (const { overlay, before, range, handle, image, surface } of views) {
    observer.observe(surface);
    observer.observe(image);
    for (const media of [before, image]) {
      media.addEventListener("load", layout);
      media.addEventListener("error", layout);
    }
    range.addEventListener("input", () => setSplit(range.valueAsNumber));

    let activePointer = null;
    function moveHandle(event) {
      if (activePointer !== event.pointerId) return;
      event.stopPropagation();
      const { left, width } = overlay.getBoundingClientRect();
      if (width > 0) setSplit((event.clientX - left) / width * 100);
    }

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || activePointer !== null) return;
      event.preventDefault();
      range.focus({ preventScroll: true });
      activePointer = event.pointerId;
      handle.setPointerCapture(activePointer);
      moveHandle(event);
    });
    handle.addEventListener("pointermove", moveHandle);
    handle.addEventListener("pointerup", moveHandle);
    handle.addEventListener("lostpointercapture", (event) => {
      if (activePointer === event.pointerId) activePointer = null;
    });
    for (const type of ["click", "dblclick"]) handle.addEventListener(type, stop);
  }
  setSplit(50);

  return { update, layout };
}
