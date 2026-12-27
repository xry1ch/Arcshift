import { readDraftAsset, writeDraftAsset } from "./draft-media.js";
import { preparePhoto } from "./character-swap.js";
import { png, uploadCharacterPng } from "./character-media.js";
import { isImageFile } from "./image-input.js";
import { isVideoContainer } from "./post-media.js";

const $ = id => document.getElementById(id);
const sourceKey = "video-edit-source";
const pictureKey = mode => "video-edit-picture-" + mode;

function notice(id, message = "") {
  $(id).textContent = message;
  $(id).hidden = !message;
}

async function upload(file) {
  const response = await fetch("/api/post-upload?kind=video&panel=video-edit", {
    method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file, signal: AbortSignal.timeout(120_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not upload this video.");
  return result.name;
}

// A separate decoder keeps thumbnail seeks out of the player's audio and playhead.
function filmstrip(url, duration) {
  const canvas = $("ve-frames"), context = canvas.getContext("2d");
  const reader = document.createElement("video");
  reader.muted = reader.playsInline = true;
  const count = Math.max(5, Math.min(12, Math.round((canvas.clientWidth || 320) / 48))), size = 100;
  canvas.width = count * size;
  canvas.height = size;
  let index = 0;
  function release() {
    reader.onloadedmetadata = reader.onseeked = reader.onerror = null;
    reader.removeAttribute("src");
    reader.load();
  }
  const next = () => { reader.currentTime = (index + 0.5) * duration / count; };
  reader.onloadedmetadata = next;
  reader.onseeked = () => {
    const w = reader.videoWidth, h = reader.videoHeight, edge = Math.min(w, h);
    if (!edge) return release();
    context.drawImage(reader, (w - edge) / 2, (h - edge) / 2, edge, edge, index * size, 0, size - 1, size);
    if (++index < count) next();
    else release();
  };
  reader.onerror = release;
  reader.src = url;
  return release;
}

function createClipRange(video, changed, save) {
  const strip = $("ve-strip"), play = $("ve-play"), start = $("ve-start"), end = $("ve-end");
  const handles = [$("ve-in"), $("ve-out")];
  const round = value => Math.round(value * 100) / 100;
  const clamp = (n, low, high) => Math.min(high, Math.max(low, round(n)));
  let profile, total = 0, fresh = false, release, drag, playing = false, frame;
  const finish = () => round(profile.start + profile.duration);
  const bound = () => total || 86400;
  function draw() {
    const a = profile.start, b = finish();
    start.value = a; end.value = b;
    start.max = round(b - 1); end.min = round(a + 1); end.max = bound();
    $("ve-trim").hidden = total < 1;
    $("ve-times").hidden = !video.src || (total > 0 && total < 1);
    notice("ve-clip-info", total && total < 1 ? "Choose a video at least one second long."
      : profile.duration > 60 ? "Long selections load many frames into memory. Shorten the range if memory is limited."
      : !total ? "Choose a playable video to trim it visually." : "");
    if (total < 1) return;
    $("ve-length").textContent = profile.duration.toFixed(2) + " s";
    $("ve-all").disabled = a === 0 && b === total;
    strip.style.setProperty("--in", a / total * 100 + "%");
    strip.style.setProperty("--out", b / total * 100 + "%");
    for (const [i, handle] of handles.entries()) {
      handle.setAttribute("aria-valuenow", i ? b : a);
      handle.setAttribute("aria-valuemin", i ? end.min : 0);
      handle.setAttribute("aria-valuemax", i ? total : start.max);
      handle.setAttribute("aria-valuetext", (i ? b : a) + " seconds");
    }
  }
  function update(a, b, seek = a) {
    const moved = a !== profile.start;
    if (moved || b !== finish()) {
      profile.start = a;
      profile.duration = round(b - a);
      changed(moved);
      if (!drag) save(profile);
    }
    draw();
    if (total && seek !== null) {
      video.pause();
      video.currentTime = seek;
    }
  }
  function edge(i, value) {
    const a = profile.start, b = finish();
    if (i) {
      const last = clamp(value, round(a + 1), bound());
      update(a, last, last - 1 / 24);
    } else update(clamp(value, 0, round(b - 1)), b);
  }
  function initialize() {
    if (!profile) return;
    if (total < 1) { draw(); return; }
    const a = fresh ? 0 : clamp(profile.start, 0, round(total - 1));
    const length = fresh ? (total <= 15 ? total : 6) : profile.duration;
    fresh = false;
    update(a, clamp(a + length, round(a + 1), total), null);
    if (!playing) head();
  }
  function head() {
    if (total) $("ve-head").style.left = Math.min(100, video.currentTime / total * 100) + "%";
    if (!playing) return;
    if (video.currentTime >= finish()) { video.pause(); video.currentTime = Math.min(video.duration, finish()); }
    else frame = requestAnimationFrame(head);
  }
  function playback(active) {
    playing = active;
    play.classList.toggle("playing", active);
    play.title = play.ariaLabel = active ? "Pause selection" : "Play selection";
    cancelAnimationFrame(frame);
    if (active) head();
  }
  video.addEventListener("pause", () => playback(false));
  video.addEventListener("timeupdate", () => { if (!playing || video.currentTime >= finish()) head(); });
  play.onclick = async () => {
    if (playing) return video.pause();
    video.currentTime = profile.start;
    try { await video.play(); playback(!video.paused); }
    catch { playback(false); }
  };
  $("ve-all").onclick = () => update(0, total);
  for (const [i, field] of [start, end].entries()) {
    field.onchange = () => Number.isFinite(field.valueAsNumber) ? edge(i, field.valueAsNumber) : draw();
    field.onkeydown = event => {
      if (event.key === "Enter") { event.preventDefault(); field.blur(); }
    };
    handles[i].onkeydown = event => {
      const value = i ? finish() : profile.start, step = event.shiftKey ? 1 : 0.1;
      const next = { ArrowLeft: value - step, ArrowDown: value - step, ArrowRight: value + step, ArrowUp: value + step, Home: 0, End: total }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      edge(i, next);
    };
  }
  strip.onpointerdown = event => {
    if (event.button !== 0 || drag) return;
    const { left, width } = strip.getBoundingClientRect();
    const at = (event.clientX - left) / width * total;
    const a = profile.start, b = finish();
    let side = handles.indexOf(event.target);
    if (side < 0 && (at < a || at > b)) {
      side = at < a ? 0 : 1;
      edge(side, at);
    }
    video.pause();
    if (side >= 0) handles[side].focus({ preventScroll: true });
    else video.currentTime = at;
    drag = { id: event.pointerId, side, x: event.clientX, width, a: profile.start, b: finish() };
    strip.setPointerCapture(event.pointerId);
  };
  strip.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const { a, b, x, width, side } = drag;
    const delta = (event.clientX - x) / width * total;
    if (side >= 0) edge(side, (side ? b : a) + delta);
    else {
      const left = clamp(a + delta, 0, round(total - (b - a)));
      update(left, round(left + (b - a)));
    }
  };
  strip.onlostpointercapture = () => { drag = null; save(profile); };
  return {
    source(replaced) {
      release?.(); release = null;
      playback(false);
      total = 0; fresh = replaced;
      if (profile) draw();
    },
    metadata() {
      if (!Number.isFinite(video.duration) || !video.videoWidth) return;
      total = round(video.duration);
      const seconds = Math.floor(total);
      $("ve-total").textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
        + (total === seconds ? "" : total.toFixed(2).slice(-3));
      initialize();
      release?.();
      release = filmstrip(video.src, video.duration);
    },
    render(settings) { profile = settings; initialize(); },
    tooShort: () => total > 0 && total < 1,
  };
}

// Match H3PeopleMask's two-frame hold and ArcshiftEditMask's L1 expansion.
// The packed SAM grid is square even when the tracking video is portrait.
function createMarginPreview(canvas, layout) {
  const w = canvas.width, h = canvas.height, pitch = w + 2;
  const ctx = canvas.getContext("2d"), image = ctx.createImageData(w, h);
  const union = new Uint8Array(layout.width * layout.height / 8);
  const current = new Uint8Array(union.length), motion = new Uint8Array(pitch * (h + 2));
  const distance = new Uint8Array(motion.length);
  const exterior = new Uint8Array(distance.length), queue = new Int32Array(w * h);

  // Bilinear sampling followed by > 0 includes every contributing source pixel.
  function samples(source, target) {
    return Array.from({ length: target }, (_, i) => {
      const p = (i + 0.5) * source / target - 0.5;
      return [Math.max(0, Math.floor(p)), Math.min(source - 1, Math.ceil(p)), Math.floor(i * source / target)];
    });
  }
  const xs = samples(layout.width, w), ys = samples(layout.height, h);
  const bit = i => union[i >> 3] & (1 << (i & 7));

  function measure(masks, ids) {
    // The first mask is the visible frame. Give the temporal hold its own tint.
    union.fill(0);
    for (const bytes of masks) {
      for (const id of ids) {
        const start = id * union.length;
        for (let i = 0; i < union.length; i++) union[i] |= bytes[start + i];
      }
      if (bytes === masks[0]) current.set(union);
    }
    distance.fill(255);
    for (let y = 0; y < h; y++) {
      const a = ys[y][0] * layout.width, b = ys[y][1] * layout.width;
      for (let x = 0, i = (y + 1) * pitch + 1; x < w; x++, i++) {
        const l = xs[x][0], r = xs[x][1];
        const j = ys[y][2] * layout.width + xs[x][2];
        motion[i] = current[j >> 3] & (1 << (j & 7)) ? 0 : 55;
        distance[i] = bit(a + l) || bit(a + r) || bit(b + l) || bit(b + r)
          ? 0 : Math.min(255, distance[i - 1] + 1, distance[i - pitch] + 1);
      }
    }
    for (let y = h; y > 0; y--) {
      for (let i = y * pitch + w; i > y * pitch; i--) {
        distance[i] = Math.min(distance[i], distance[i + 1] + 1, distance[i + pitch] + 1);
      }
    }
  }

  function paint(margin) {
    // Flood the exterior from all four edges, leaving enclosed holes filled like the node.
    exterior.fill(0);
    exterior.fill(1, 0, pitch);
    exterior.fill(1, (h + 1) * pitch);
    for (let y = 1; y <= h; y++) exterior[y * pitch] = exterior[y * pitch + w + 1] = 1;
    let tail = 0;
    function visit(i) {
      if (!exterior[i] && distance[i] > margin) {
        exterior[i] = 1;
        queue[tail++] = i;
      }
    }
    for (let x = 1; x <= w; x++) { visit(pitch + x); visit(h * pitch + x); }
    for (let y = 1; y <= h; y++) { visit(y * pitch + 1); visit(y * pitch + w); }
    for (let k = 0; k < tail; k++) {
      const i = queue[k];
      visit(i - 1); visit(i + 1); visit(i - pitch); visit(i + pitch);
    }
    const pixels = image.data;
    for (let y = 1, p = 0; y <= h; y++) {
      for (let i = y * pitch + 1; i <= y * pitch + w; i++, p += 4) {
        pixels[p] = 74; pixels[p + 1] = 221; pixels[p + 2] = 244;
        pixels[p + 3] = !distance[i] ? motion[i] : exterior[i] ? 0 :
          exterior[i - 1] || exterior[i + 1] || exterior[i - pitch] || exterior[i + pitch] ? 245 : 116;
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  return { measure, paint };
}

function createObjectPicker(video, onChange, getMargin) {
  const view = $("ve-track-view"), canvas = $("ve-object-overlay"), ctx = canvas.getContext("2d");
  const play = $("ve-track-play"), seek = $("ve-track-seek"), list = $("ve-object-list");
  let data, selected, frame, hover, image, callback, pending, expired;
  const chunks = new Map();
  const overlay = $("ve-margin-overlay"), hint = $("ve-margin-hint");
  let margin, showMargin, painted, measured, supportsMargin;


  function resize() {
    if (!data || !video.videoWidth) return;
    const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
    canvas.style.width = overlay.style.width = video.videoWidth * scale + "px";
    canvas.style.height = overlay.style.height = video.videoHeight * scale + "px";
  }
  new ResizeObserver(resize).observe(video);

  function updateButtons() {
    for (const [i, button] of [...list.children].entries()) {
      button.setAttribute("aria-pressed", i === 0 ? !selected : !!selected?.has(i - 1));
    }
    notice("ve-object-count", selected?.size === 0 ? "Select an object" :
      (selected?.size ?? data.count) + " of " + data.count);
  }

  function toggle(id) {
    if (id === -1) selected = null;
    else if (!selected) selected = new Set([id]);
    else if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    updateButtons();
    showMargin = supportsMargin && selected?.size !== 0;
    measured = null;
    draw();
    drawMargin();
    onChange();
  }

  // SAM packs the low bit first. Intersect the actual mask, including holes and
  // overlaps, in the same track order as the numbered preview.
  const stride = () => canvas.width * canvas.height / 8;
  function hit(event, bytes) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left) * video.videoWidth / rect.width);
    const y = Math.floor((event.clientY - rect.top) * video.videoHeight / rect.height);
    if (x < 0 || y < 0 || x >= video.videoWidth || y >= video.videoHeight) return -1;
    const index = Math.floor(y * canvas.height / video.videoHeight) * canvas.width + Math.floor(x * canvas.width / video.videoWidth);
    for (let id = 0; id < data.count; id++) {
      if (bytes[id * stride() + (index >> 3)] & (1 << (index & 7))) return id;
    }
    return -1;
  }

  function draw() {
    if (!data) return;
    const bytes = currentMasks();
    if (!bytes || (!selected && hover < 0)) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const pixels = image.data, size = stride();
    for (let i = 0, p = 0; i < size; i++) {
      let chosen = 0;
      if (selected) for (const id of selected) chosen |= bytes[id * size + i];
      const pointed = hover < 0 ? 0 : bytes[hover * size + i];
      for (let bit = 1; bit <= 128; bit <<= 1) {
        const bright = pointed & bit;
        pixels[p] = pixels[p + 1] = pixels[p + 2] = bright ? 255 : 0;
        pixels[p + 3] = bright ? 85 : selected && !(chosen & bit) ? 148 : 0;
        p += 4;
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  function drawMargin() {
    hint.hidden = !showMargin;
    overlay.hidden = true;
    if (!showMargin || !data || !video.videoWidth || expired) return;
    if (!margin) {
      overlay.width = video.videoWidth;
      overlay.height = video.videoHeight;
      margin = createMarginPreview(overlay, data.maskLayout);
    }
    const value = Math.max(0, Math.min(120, Math.round(getMargin()) || 0));
    if (!value) return;
    if (measured !== frame) {
      const masks = [];
      for (let i = Math.max(0, frame - 2); i <= Math.min(data.frames - 1, frame + 2); i++) {
        const bytes = currentMasks(i);
        if (!bytes) return;
        if (i === frame) masks.unshift(bytes);
        else masks.push(bytes);
      }
      margin.measure(masks, selected || Array.from({ length: data.count }, (_, i) => i));
      measured = frame;
    }
    margin.paint(value);
    overlay.hidden = false;
  }

  function currentMasks(index = frame) {
    const batch = data.maskLayout.batch, offset = index % batch;
    const size = stride() * data.count;
    return chunks.get(index - offset)?.subarray(offset * size, (offset + 1) * size);
  }

  function loadFrame(next) {
    if (!data || expired) return;
    frame = Math.min(data.frames - 1, Math.max(0, next));
    seek.value = frame;
    $("ve-track-time").textContent = (frame + 1) + " / " + data.frames;
    hover = -1;
    draw();
    drawMargin();
    const batch = data.maskLayout.batch, hold = supportsMargin ? 2 : 0;
    const start = Math.floor(Math.max(0, frame - hold) / batch) * batch;
    const end = Math.min(data.frames - 1, frame + hold);
    const missing = [];
    for (let i = start; i <= end; i += batch) if (!chunks.has(i)) missing.push(i);
    if (!missing.length) return;
    const key = missing.join(",");
    if (pending?.key === key) return pending.done;
    pending?.controller.abort();
    const controller = new AbortController();
    pending = { key, controller, done: Promise.all(missing.map(i => loadMasks(i, controller.signal))) };
    return pending.done;
  }

  async function loadMasks(start, signal) {
    try {
      const res = await fetch("/api/video-edit/masks/" + data.signature + "/" + start, { signal });
      if (!res.ok) throw new Error();
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (signal.aborted) return;
      const length = Math.min(data.maskLayout.batch, data.frames - start);
      if (bytes.length !== stride() * data.count * length) throw new Error();
      chunks.set(start, bytes);
      if (chunks.size > 5) {
        for (const i of chunks.keys()) {
          if (i + data.maskLayout.batch <= frame - 2 || i > frame + 2) { chunks.delete(i); break; }
        }
      }
      draw();
      drawMargin();
    } catch {
      if (signal.aborted) return;
      expired = true;
      video.pause();
      notice("ve-object-hint", "Mask data unavailable. Choose Recalculate to select objects again.");
      onChange();
    }
  }

  canvas.onclick = async event => {
    video.pause();
    if (!data || painted || expired || video.seeking || video.readyState < 2) return;
    const shown = frame, preview = data;
    if (!currentMasks()) await loadFrame(shown);
    if (data !== preview || frame !== shown || !currentMasks()) return;
    const id = hit(event, currentMasks());
    if (id >= 0) toggle(id);
  };
  canvas.onpointermove = event => {
    if (!data || painted || !video.paused || !currentMasks()) return;
    const id = hit(event, currentMasks());
    if (id !== hover) { hover = id; draw(); }
  };
  canvas.onpointerleave = () => { hover = -1; draw(); };
  function follow(_, info) {
    if (!data) return;
    loadFrame(Math.round(info.mediaTime * 24));
    callback = video.requestVideoFrameCallback(follow);
  }
  video.onloadeddata = () => {
    if (!data) return;
    resize();
    loadFrame(0);
    if (video.requestVideoFrameCallback) callback = video.requestVideoFrameCallback(follow);
  };
  video.ontimeupdate = () => {
    if (data && !video.requestVideoFrameCallback) loadFrame(Math.floor(video.currentTime * 24));
  };
  video.onseeked = () => loadFrame(Math.floor(video.currentTime * 24));
  seek.oninput = () => { video.pause(); video.currentTime = (+seek.value + 0.5) / 24; };
  play.onclick = () => video.paused ? video.play() : video.pause();
  video.onplay = video.onpause = () => {
    play.classList.toggle("playing", !video.paused);
    play.ariaLabel = play.title = (video.paused ? "Play" : "Pause") + " tracking preview";
  };
  $("ve-track-expand").onclick = () => document.fullscreenElement ? document.exitFullscreen() : view.requestFullscreen();

  return {
    marginChanged() {
      if (!data || !supportsMargin) return;
      showMargin = selected?.size !== 0;
      drawMargin();
    },
    set(state, mode, fromPaint = false) {
      if (callback != null) video.cancelVideoFrameCallback(callback);
      callback = null;
      pending?.controller.abort();
      pending = null;
      chunks.clear();
      if (!state || data?.signature !== state.signature) selected = null;
      data = state;
      painted = fromPaint;
      supportsMargin = mode === "change" || mode === "remove";
      showMargin = !!data && supportsMargin && (painted || !!selected?.size);
      measured = margin = null;
      overlay.hidden = hint.hidden = true;
      frame = 0;
      hover = -1;
      expired = false;
      image = null;
      list.replaceChildren();
      video.controls = canvas.hidden = $("ve-objects").hidden = $("ve-object-controls").hidden = !data;
      if (!data) return;
      $("ve-objects").hidden = painted;
      canvas.hidden = painted;
      canvas.width = data.maskLayout.width;
      canvas.height = data.maskLayout.height;
      image = ctx.createImageData(canvas.width, canvas.height);
      seek.max = data.frames - 1;
      $("ve-object-action").textContent = mode === "background" ? "Objects to keep" : mode === "remove" ? "Objects to remove" : "Objects to edit";
      notice("ve-object-hint");
      for (let id = -1; id < data.count; id++) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = id < 0 ? "All" : "#" + id;
        button.ariaLabel = id < 0 ? "All objects" : "Object " + id;
        button.onclick = () => toggle(id);
        list.append(button);
      }
      updateButtons();
    },
    active: () => !!data,
    ready: () => !expired && selected?.size !== 0,
    selection: () => data && !painted ? { objectTracks: selected ? [...selected] : Array.from({ length: data.count }, (_, i) => i),
      signature: data.signature } : {},
  };
}

export function trackingProgress(state, scan, now = performance.now()) {
  const { node, step, steps } = state;
  const stage = state.status === "queued" ? "Queued for tracking" : ({
    source: "Loading video", tracking_size: "Resizing video", sam: "Loading SAM 3.1",
    target: "Encoding target", paint: "Loading mask", initial: "Preparing mask",
    track: "Tracking with SAM 3.1", tracks: "Preparing masks", track_preview: "Building preview",
  })[node] || "Preparing tracking";
  if (scan.stage !== stage) {
    scan.stage = stage;
    scan.first = null;
  }
  if (!["track", "track_preview"].includes(node) || !(steps > 0 && step > 0 && step <= steps)) {
    return { message: stage + "…" };
  }
  const percent = Math.floor(step * 100 / steps);
  let message = stage + " · " + step + "/" + steps + " frames · " + percent + "%";
  // Measure only this pass. Loading the checkpoint can take longer than tracking.
  scan.first ??= { step, now };
  const elapsed = now - scan.first.now;
  if (elapsed >= 1000 && step > scan.first.step && step < steps) {
    const seconds = Math.ceil((steps - step) * elapsed / (step - scan.first.step) / 1000);
    message += " · ~" + seconds + "s left in this phase";
  }
  return { message, percent };
}

export function createVideoEdit({ api, isActive, profiles, onChange, saveRange, fillSelect, setControl, editFrameMask }) {
  const input = $("video-edit-input"), video = $("ve-video"), photo = $("ve-photo");
  const find = $("ve-find"), tracks = $("ve-tracks"), rows = $("ve-assignments");
  const recalculate = $("ve-recalculate");
  const progress = $("ve-progress");
  const trackView = $("ve-track-view"), objects = createObjectPicker(tracks, onChange, () => settings.margin);
  let source, picture, catalog, settings, busy = false, loaded = false, missing = [];
  const pictures = new Map();
  let detection, scan, pendingCharacter, mask;
  const thumb = $("ve-source-thumb"), still = thumb.querySelector("canvas");
  const context = still.getContext("2d");
  let thumbFrame;

  // Mirror the central player in Source video without a second decoder or playback clock.
  function drawSource() {
    cancelAnimationFrame(thumbFrame);
    if (thumb.hidden || video.readyState < 2) return;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
    if (still.width !== w || still.height !== h) { still.width = w; still.height = h; }
    context.drawImage(video, 0, 0, w, h);
    if (!video.paused && !video.ended) thumbFrame = requestAnimationFrame(drawSource);
  }
  for (const event of ["loadeddata", "seeked", "play", "pause"]) video.addEventListener(event, drawSource);
  thumb.onclick = () => video.paused ? video.play().catch(() => {}) : video.pause();

  let trackingRevision = "";
  const trim = createClipRange(video, moved => {
    if (moved) mask = null;
    if (detection || trackingRevision || !$("ve-track-status").hidden || !$("ve-cache").hidden) clearTracks();
    if (scan) void cancelScan("Clip range changed.");
    if (isActive()) { refresh(); onChange(); }
  }, saveRange);

  function clearTracks(keepCache = false) {
    if (!keepCache) {
      trackingRevision = "";
      notice("ve-cache");
    }
    detection = null;
    rows.replaceChildren();
    rows.hidden = trackView.hidden = true;
    objects.set(null);
    tracks.pause();
    tracks.removeAttribute("src");
    notice("ve-track-status");
  }

  function showFile(element, file) {
    if (element.src) URL.revokeObjectURL(element.src);
    element.hidden = !file;
    if (file) element.src = URL.createObjectURL(file);
    else element.removeAttribute("src");
  }

  function setSource(file, replaced = false) {
    clearTracks();
    mask = null;
    source = file;
    still.width = 0;
    showFile(video, file);
    trim.source(replaced);
    $("ve-clear").hidden = !file;
    $("ve-pick").querySelector("span").textContent = file ? "Replace video" : "Choose a video";
    $("ve-pick").querySelector("small").hidden = !!file;
    notice("ve-info", file?.name);
  }

  function setPicture(file) {
    picture = file;
    showFile(photo, file);
    $("ve-photo-clear").hidden = !file;
  }

  function switchMode(profile, mode) {
    if (mode === profile.mode) return;
    profile.modeDrafts ??= {};
    profile.modeDrafts[profile.mode] = { prompt: profile.prompt, target: profile.target };
    const draft = profile.modeDrafts[mode];
    profile.mode = mode;
    profile.prompt = $("ve-prompt").value = draft?.prompt || "";
    profile.target = $("ve-target").value = draft?.target || "";
    profile.margin = mode === "swap" ? 40 : 20;
    setPicture(pictures.get(mode));
    notice("ve-error");
  }

  async function attach(file, image = false) {
    if (busy || scan) throw new Error("Wait for the current video operation to finish.");
    if (file && image && settings.mode === "remove") throw new Error("Remove uses only a video. Switch modes to attach a picture.");
    busy = true;
    notice("ve-error");
    onChange();
    try {
      if (image) {
        const mode = settings.mode;
        const png = file && await preparePhoto(file);
        pictures.set(mode, png);
        if (settings.mode === mode) setPicture(png);
        if (swapTracks()) showAssignments();
        await writeDraftAsset(pictureKey(mode), png || null);
      } else {
        if (file && (file.size > 256 * 1024 * 1024 || !await isVideoContainer(file))) {
          throw new Error("Choose an MP4, MOV, WebM, MKV or AVI up to 256 MB.");
        }
        setSource(file, true);
        await writeDraftAsset(sourceKey, file || null);
      }
    } finally {
      busy = false;
      if (isActive()) refresh();
      onChange();
    }
  }

  const choose = (file, image) => attach(file, image).catch(error => notice("ve-error", error.message));
  for (const [image, picker, file, clear] of [
    [false, "ve-pick", "ve-file", "ve-clear"], [true, "ve-photo-pick", "ve-photo-file", "ve-photo-clear"],
  ]) {
    $(picker).onclick = () => $(file).click();
    $(file).onchange = event => {
      if (event.target.files.length) choose(event.target.files[0], image);
      event.target.value = "";
    };
    $(clear).onclick = () => choose(null, image);
  }
  input.ondragover = event => { event.preventDefault(); input.classList.add("drag-over"); };
  input.ondragleave = event => { if (!input.contains(event.relatedTarget)) input.classList.remove("drag-over"); };
  input.ondrop = event => {
    event.preventDefault();
    input.classList.remove("drag-over");
    const file = event.dataTransfer.files[0];
    if (file) choose(file, isImageFile(file));
  };
  document.addEventListener("paste", event => {
    if (!isActive() || document.querySelector("dialog[open]")) return;
    const file = event.clipboardData?.files[0];
    if (file) { event.preventDefault(); choose(file, isImageFile(file)); }
  });
  video.onloadedmetadata = () => {
    if (!source) return;
    trim.metadata();
    notice("ve-info", source.name + " · " + video.videoWidth + " × " + video.videoHeight + " · " + video.duration.toFixed(1) + "\u00a0s");
    if (isActive()) { refresh(); onChange(); }
  };
  video.onerror = () => {
    if (source) notice("ve-info", source.name + " · This browser cannot preview the video.");
  };
  video.onloadeddata = () => { if (isActive()) refresh(); };

  function applyMask(selection) {
    mask = selection;
    clearTracks(); refresh(); onChange();
  }
  $("ve-mask-clear").onclick = () => applyMask(null);
  $("ve-paint").onclick = async () => {
    notice("ve-error");
    try {
      video.pause();
      if (Math.abs(video.currentTime - settings.start) > 0.01) {
        video.currentTime = settings.start;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Could not seek to the first frame.")), 6000);
          video.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
      if (!isActive()) return;
      const frame = document.createElement("canvas");
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      frame.width = Math.round(video.videoWidth * scale);
      frame.height = Math.round(video.videoHeight * scale);
      frame.getContext("2d").drawImage(video, 0, 0, frame.width, frame.height);
      editFrameMask(frame, mask || null, applyMask);
    } catch (error) { notice("ve-error", error.message); }
  };
  async function uploadMask(selection) {
    const { width, height } = selection;
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d");
    context.fillStyle = "black";
    context.fillRect(0, 0, width, height);
    context.drawImage(selection, 0, 0);
    return uploadCharacterPng(await png(canvas, width, height), "video-edit");
  }

  function showAssignments() {
    const previous = [...rows.querySelectorAll("select")].map(select => select.value);
    rows.replaceChildren();
    rows.hidden = !detection?.count || settings.mode !== "swap";
    if (rows.hidden) return;
    const options = profiles.choices();
    for (let i = 0; i < detection.count; i++) {
      const row = document.createElement("label");
      row.textContent = "Person " + i;
      const select = document.createElement("select");
      select.add(new Option("Keep original", ""));
      if (picture) select.add(new Option("Attached portrait", "@portrait"));
      for (const { id, name } of options) select.add(new Option(name, id));
      select.value = previous[i] ?? (detection.count === 1 ? (picture ? "@portrait" : settings.characterProfileId) : "");
      if (select.selectedIndex < 0) select.value = "";
      select.onchange = onChange;
      row.append(select);
      rows.append(row);
    }
  }

  const assignments = () => [...rows.querySelectorAll("select")].map(select => select.value);
  const clipped = trim.tooShort;
  const swapTracks = () => settings.mode === "swap" && detection?.count > 0;
  const rtxIssue = () => !catalog?.nodes.includes("RTXVideoSuperResolution") ? "Install the NVIDIA RTX nodes and restart ComfyUI."
    : !catalog.maskRtx ? "Restart ComfyUI through Arcshift to load RTX support." : "";
  function refresh() {
    if (!settings) return;
    const swap = settings.mode === "swap", remove = settings.mode === "remove", background = settings.mode === "background";
    const scene = settings.mode === "scene";
    $("swap-character").hidden = !swap || !!picture || swapTracks();
    $("ve-reference").hidden = remove;
    $("ve-photo-pick").querySelector("span").textContent = picture ? "Replace picture" : swapTracks() ? "Attach a portrait" : swap ? "Or choose a portrait" : "Choose a reference picture";
    $("ve-target-field").hidden = $("ve-mask-tools").hidden = swap || scene;
    $("ve-paint").disabled = !!scan || !source || video.readyState < 2 || clipped();
    for (const control of document.querySelectorAll('#ve-mode, #ve-target, #ve-mask-clear, #ve-tracking-speed, #ve-models [data-setting="sam"], #ve-reset, #ve-clear')) {
      control.disabled = !!scan;
    }
    $("ve-all").inert = $("ve-strip").inert = $("ve-times").inert = !!scan;
    progress.hidden = !scan;
    $("ve-paint").textContent = mask ? "Edit painted mask" : "Paint first frame";
    $("ve-mask-clear").hidden = !mask;
    const objectEdit = settings.mode === "change";
    const preserve = objectEdit && settings.keepOriginalDetail;
    $("ve-detail").hidden = !objectEdit;
    $("ve-faces").hidden = !preserve;
    const facesUnavailable = catalog && !catalog.faceProtection;
    $("ve-faces-enabled").disabled = !!facesUnavailable && !settings.protectFaces;
    notice("ve-faces-hint", preserve && facesUnavailable ? "Protect faces needs InsightFace buffalo_l. Restart ComfyUI after installation." : "");
    $("ve-upscale").hidden = !preserve;
    if (preserve) {
      const issue = catalog && rtxIssue();
      const native = source && video.videoWidth && Math.min(video.videoWidth, video.videoHeight) <= Math.round(parseInt(settings.resolution, 10) / 32) * 32;
      $("ve-upscale-enabled").disabled = (!!issue || !!native) && !settings.maskUpscale;
      $("ve-rtx-options").hidden = !settings.maskUpscale || !!issue || !!native;
      notice("ve-upscale-hint", issue || (native ? "RTX skipped at source resolution." : ""));
    }
    $("ve-resolution-label").textContent = preserve ? "H3 resolution" : "Resolution";
    const output = source && video.videoWidth ? video.videoWidth + " × " + video.videoHeight : "Original size";
    notice("ve-output-info", preserve && catalog && !catalog.h3Detail
      ? "Restart ComfyUI through Arcshift to load Keep original detail, or turn it off."
      : preserve ? output + " · 24 fps · Original audio"
      : "Original audio · 24 fps · Source aspect ratio");
    $("ve-margin").hidden = scene;
    $("ve-tracking-speed").hidden = !!mask;
    notice("ve-help", scene ? "Use a picture for the person, setting and lighting. The video guides the movement."
      : mask ? "SAM will follow the painted area. The target text describes it for H3." : "");
    $("ve-target-field").querySelector("span").textContent = background ? "What to keep" : remove ? "What to remove" : "What to change";
    $("ve-target").placeholder = background ? "person" : "Jacket, hair, car…";
    $("ve-direction").textContent = swap || scene ? "Additional instructions (optional)" : remove ? "Fill with (optional)" : background ? "New background" : "Change to";
    $("ve-prompt").placeholder = swap || scene ? "Describe any other changes…" : remove ? "Leave blank to match the surroundings" : background ? "A sunlit forest…" : "A black leather jacket…";
    notice("ve-track-hint", objectEdit || objects.active() ? "" : swapTracks() ? "Match the numbers to an attached portrait or saved characters. Choose up to four different identities."
      : swap ? "Replaces the largest person automatically. For a group, find people and assign characters by number."
      : scene ? "The largest person's silhouette guides the new scene."
      : mask ? "Preview the painted object's movement." : background ? "Preview tracking to choose which objects to keep."
      : "Describe the target in English, then preview tracking to pick objects in the video.");
    find.textContent = scan ? "Cancel tracking" : detection ? (swap ? "Use automatic selection" : trackView.hidden ? "Show preview" : "Close preview") : swap ? "Find people" : "Preview tracking";
    find.disabled = busy || !catalog || !source || !settings.sam || clipped() || (!swap && !scene && !background && !settings.target.trim());
    recalculate.disabled = find.disabled || !!scan;
    const sparse = catalog?.nodes.includes("H3SLAAttention");
    for (const control of $("ve-sparse").parentElement.querySelectorAll("input")) control.disabled = !sparse;
    notice("ve-sparse-hint", sparse ? "" : "Sparse attention requires PlagueKind Nodes.");
    notice("ve-model-status", missing.length ? "Missing models · " + missing.join(", ") + ". Check Advanced and refresh ComfyUI." : "");
  }

  async function cancelScan(reason) {
    const active = scan;
    if (!active) return;
    scan = null;
    notice("ve-track-status", reason || "You cancelled tracking.");
    if (active.id) {
      try { await api("/api/cancel", { id: active.id }); }
      catch (error) {
        if (!scan && !detection) notice("ve-track-status", "Could not confirm cancellation. " + error.message);
      }
    }
  }

  find.onclick = () => {
    if (!scan && objects.active()) {
      tracks.pause();
      trackView.hidden = !trackView.hidden;
      refresh(); onChange();
      return;
    }
    if (scan) {
      if (!window.confirm("Cancel tracking? Progress on this pass will be lost.")) return;
      void cancelScan();
      refresh(); onChange();
      return;
    }
    if (detection) {
      clearTracks(true); refresh(); onChange();
      return;
    }
    return scanTracks(false);
  };
  recalculate.onclick = () => scanTracks(true);

  async function scanTracks(force) {
    if (scan) return;
    const current = scan = {};
    const request = structuredClone(settings);
    delete request.modeDrafts;
    request.trackingRevision = force ? crypto.randomUUID() : trackingRevision;
    progress.classList.add("indeterminate");
    progress.firstElementChild.style.width = "0%";
    refresh(); onChange();
    notice("ve-track-status", "Preparing video…");
    try {
      if (mask) request.initialMask = await uploadMask(mask);
      request.source = await upload(source);
      if (scan !== current) return;
      const { id } = await api("/api/video-edit/track", request, 120_000);
      if (scan !== current) { await api("/api/cancel", { id }); return; }
      current.id = id;
      while (scan === current) {
        const state = await api("/api/jobs/" + encodeURIComponent(id));
        if (scan !== current) return;
        if (state.status === "tracks-ready") {
          if (detection?.signature !== state.signature) rows.replaceChildren();
          trackingRevision = request.trackingRevision;
          detection = state;
          trackView.hidden = false;
          const pick = (!mask || settings.mode !== "background") && ["change", "remove", "background"].includes(settings.mode) && state.count && state.cached && state.maskLayout;
          objects.set(pick ? state : null, settings.mode, !!mask);
          tracks.src = state.video.url;
          notice("ve-cache", state.cached ? "Cached · " + state.frames + " frames" : "");
          notice("ve-track-status", pick ? "" : !state.count ? "No subjects found. Try another section or target."
            : !state.cached && state.maskLayout === undefined && !mask && !["swap", "scene"].includes(settings.mode)
              ? "Object selection needs cached tracking. Try a shorter clip or restart ComfyUI."
              : "Tracked subjects · " + state.count);
          showAssignments();
          break;
        }
        if (state.status === "discarded") throw new Error("ComfyUI reported an interruption." + (current.stage ? " Last stage: " + current.stage + "." : ""));
        if (state.status === "missing") throw new Error("ComfyUI no longer lists this tracking job. Try again.");
        if (!["running", "queued"].includes(state.status)) throw new Error(state.error || "Tracking stopped.");
        const { message, percent } = trackingProgress(state, current);
        progress.classList.toggle("indeterminate", percent == null);
        progress.firstElementChild.style.width = (percent ?? 0) + "%";
        notice("ve-track-status", message);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    } catch (error) {
      if (scan === current) notice("ve-track-status", error.message);
    } finally {
      if (scan === current) { scan = null; refresh(); onChange(); }
    }
  }

  return {
    placePlayers(available) {
      const largeSource = !!(available && source && trackView.hidden);
      for (const [player, slot, large] of [[video, $("ve-player"), largeSource], [trackView, $("ve-track-player"), available && !trackView.hidden]]) {
        const parent = large ? $("preview-canvas") : slot;
        if (player.parentElement !== parent) {
          if (parent.moveBefore) parent.moveBefore(player, null);
          else parent.append(player);
        }
        slot.hidden = player.hidden || (player === trackView && large);
      }
      const hideThumb = !largeSource;
      if (thumb.hidden !== hideThumb) {
        thumb.hidden = hideThumb;
        drawSource();
      }
    },
    switchMode,
    async load(profile) {
      const modes = [...$("ve-mode").options].map(option => option.value);
      if (!modes.includes(profile.mode)) {
        profile.mode = "swap";
        profile.prompt = profile.target = "";
      }
      if (!loaded) {
        const references = modes.filter(mode => mode !== "remove");
        const [file, legacy, ...images] = await Promise.all([readDraftAsset(sourceKey), readDraftAsset("video-edit-picture"),
          ...references.map(mode => readDraftAsset(pictureKey(mode)))]);
        if (!source && file) setSource(file);
        references.forEach((mode, index) => pictures.set(mode, images[index]));
        // Earlier versions stored one reference for all modes.
        const owner = profile.mode === "remove" ? "swap" : profile.mode;
        if (legacy && pictures.get(owner) === undefined) {
          pictures.set(owner, legacy);
          await writeDraftAsset(pictureKey(owner), legacy);
          await writeDraftAsset("video-edit-picture", null);
        }
        loaded = true;
      }
      if (picture !== pictures.get(profile.mode)) setPicture(pictures.get(profile.mode));
      if (pendingCharacter) {
        if (scan) {
          pendingCharacter = null;
          notice("ve-error", "Finish or cancel tracking before switching characters.");
          return;
        }
        clearTracks(profile.mode === "swap");
        switchMode(profile, "swap");
        if (picture) {
          pictures.delete("swap");
          setPicture(null);
          await writeDraftAsset(pictureKey("swap"), null);
        }
        profile.characterProfileId = pendingCharacter;
        pendingCharacter = null;
      }
    },
    useCharacter(id) { pendingCharacter = id; },
    transfer: file => attach(file),
    render(profile, data) {
      if (settings && settings !== profile) { clearTracks(); void cancelScan("Settings changed."); mask = null; }
      profile.segmentSeconds ??= 15;
      profile.keepOriginalDetail ??= true;
      profile.protectFaces ??= false;
      profile.maskUpscale ??= false;
      profile.rtxQuality ??= "HIGH";
      settings = profile;
      trim.render(profile);
      catalog = data;
      missing = [];
      for (const select of $("ve-models").querySelectorAll("select")) {
        const key = select.dataset.setting;
        const names = catalog?.choices[key] || [];
        if (catalog && !names.includes(settings[key])) {
          if (key === "sam") { clearTracks(); void cancelScan("Tracking checkpoint changed."); }
          settings[key] = names[0] || "";
        }
        if (!names.length && catalog) missing.push(select.parentElement.firstChild.textContent);
        fillSelect('#ve-models [data-setting="' + key + '"]', names, settings[key]);
      }
      if (catalog && !catalog.nodes.includes("H3SLAAttention")) settings.sparseRatio = 0;
      for (const element of document.querySelectorAll('[data-panel-only~="video-edit"] [data-setting]')) {
        setControl(element, settings[element.dataset.setting]);
      }
      showAssignments();
      refresh();
    },
    refresh,
    changed(key) {
      if (key === "margin") objects.marginChanged();
      if (["mode", "target", "sam", "start", "duration", "trackingSpeed"].includes(key)) {
        if (["start", "mode"].includes(key)) mask = null;
        clearTracks();
        void cancelScan("Tracking settings changed.");
      }
      if (key === "mode") {
        for (const field of $("ve-margin").querySelectorAll("[data-setting]")) setControl(field, settings.margin);
      }
    },
    requirement() {
      if (!settings || busy) return "Preparing input…";
      if (!source) return "Choose a video";
      if (scan) return "Tracking…";
      if (missing.length) return "Check models in Advanced";
      if (clipped()) return "Extend the clip range";
      if (!objects.ready()) return "Check tracked objects";
      if (settings.mode === "change" && settings.keepOriginalDetail) {
        if (!catalog?.h3Detail) return "Restart ComfyUI or turn off Keep original detail";
        if (settings.protectFaces && !catalog.faceProtection) return "Check Protect faces";
        if (settings.maskUpscale && rtxIssue()) return "Check Upscale masked area";
      }
      if (swapTracks()) {
        const count = new Set(assignments().filter(Boolean)).size;
        return !count ? "Assign a character" : count > 4 ? "Use up to four identities" : "";
      }
      if (settings.mode === "swap") return picture || profiles.ready() ? "" : "Choose a character or portrait";
      if (settings.mode === "scene") return picture ? "" : "Choose a reference picture";
      if (settings.mode !== "background" && !settings.target.trim()) return "Name the target";
      return settings.mode === "remove" || settings.prompt.trim() || picture ? "" : "Describe the result or add a picture";
    },
    async prepare(values) {
      delete values.modeDrafts;
      const file = source, image = picture, selection = mask;
      if (trackingRevision) values.trackingRevision = trackingRevision;
      Object.assign(values, objects.selection());
      if (swapTracks()) {
        Object.assign(values, { signature: detection.signature, assignments: assignments() });
        if (values.assignments.includes("@portrait")) values.picture = await uploadCharacterPng(image, "video-edit");
      }
      else if (values.mode !== "remove" && image) values.picture = await uploadCharacterPng(image, "video-edit");
      if (selection) values.initialMask = await uploadMask(selection);
      return { source: await upload(file), sourceLabel: file.name };
    },
    close() {
      video.pause(); tracks.pause();
    },
  };
}
