import { insertDirection, uploadVideoAsset } from "./video-media.js";
import { loraTitle, pickLora } from "./lora-picker.js";
import { maxExtension, extensionFrames, videoDimensions, VIDEO_CONTEXTS } from "./video-size.js";

const $ = (selector) => document.querySelector(selector);
const seconds = (frames) => (frames / 24).toFixed(2) + " s";

function showSlider(input, suffix = "") {
  const value = input.value + suffix;
  input.nextElementSibling.value = value;
  input.setAttribute("aria-valuetext", value);
}

function setupClipImport(getSettings, importClip) {
  const dialog = $("#import-clip-dialog"), form = $("#import-clip-form"), file = $("#import-clip-file");
  const player = $("#import-clip-preview"), length = $("#import-clip-length"), end = $("#import-clip-end");
  const submit = form.querySelector("[type=submit]"), close = form.querySelector("[data-close]");
  const error = $("#import-clip-error"), summary = $("#import-clip-summary");
  let settings, url;
  function report(message = "") { error.textContent = message; error.hidden = !message; }
  function clear() {
    if (url) URL.revokeObjectURL(url);
    url = null; player.pause(); player.removeAttribute("src"); player.load(); player.hidden = true;
    submit.disabled = true; length.replaceChildren(); end.value = ""; report();
    summary.textContent = "Prepare a shot at 24 fps with the current image and text model. Approve the result to continue it on the timeline.";
  }
  $("#import-clip").onclick = () => {
    form.reset(); clear(); dialog.showModal();
  };
  dialog.addEventListener("close", clear);
  dialog.addEventListener("cancel", (event) => { if (close.disabled) event.preventDefault(); });
  file.onchange = () => {
    clear();
    if (!file.files.length) return;
    if (file.files[0].size > 256 * 1024 ** 2) return report("Choose a video up to 256 MB.");
    player.src = url = URL.createObjectURL(file.files[0]);
    player.hidden = false;
  };
  player.onerror = () => { if (url) { submit.disabled = true; report("Choose a video your browser can play."); } };
  player.onloadedmetadata = () => {
    if (!url) return;
    if (!Number.isFinite(player.duration) || player.duration < 39 / 24) return report("Choose a video at least 1.63 seconds long.");
    const profile = getSettings();
    const size = videoDimensions({ ...profile, mode: "i2va" }, { width: player.videoWidth, height: player.videoHeight });
    settings = { ...profile, ...size, scaleMode: "dimensions", prompt: "" };
    const max = Math.min(379, Math.floor(player.duration * 24));
    for (let frames = 39; frames <= max; frames += 17) length.add(new Option(seconds(frames), frames));
    length.value = Math.min(124, Number(length.options[length.options.length - 1].value));
    end.value = end.max = player.duration;
    length.onchange();
    summary.textContent = `The clip will be fitted to ${size.width} × ${size.height} at 24 fps and encoded with the current H3 VAEs. Approve it to start a new sequence.`;
    submit.disabled = false;
  };
  function showEnd() {
    end.nextElementSibling.value = end.valueAsNumber.toFixed(2) + " s";
    end.setAttribute("aria-valuetext", end.nextElementSibling.value);
  }
  length.onchange = () => { end.min = Number(length.value) / 24; showEnd(); };
  end.oninput = () => { showEnd(); player.currentTime = end.valueAsNumber; };
  $("#import-clip-cut").onclick = () => { end.value = player.currentTime; showEnd(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const cut = { settings, end: end.valueAsNumber, frames: Number(length.value) };
    submit.disabled = close.disabled = file.disabled = true;
    report(); player.pause();
    try {
      const { name } = await uploadVideoAsset(file.files[0], "video", "clip", "reference");
      await importClip({ ...cut, source: name });
      dialog.close();
    } catch (failure) { report(failure.message); }
    finally { submit.disabled = close.disabled = file.disabled = false; }
  };
}

export function addAdapter(stack, catalog, initial) {
  const row = $("#adapter-template").content.firstElementChild.cloneNode(true);
  const name = row.querySelector(".adapter-name"), remove = row.querySelector(".adapter-remove");
  const [slider, strength] = row.querySelectorAll("input");
  const changed = () => stack.dispatchEvent(new Event("input", { bubbles: true }));
  function setName(value) {
    row.dataset.name = value;
    const title = loraTitle(value);
    name.querySelector("span").textContent = catalog?.loras.includes(value) ? title : "Missing · " + title;
    name.title = value;
    name.setAttribute("aria-label", "Replace LoRA · " + title);
    remove.setAttribute("aria-label", "Remove LoRA · " + title);
  }
  setName(initial.name);
  name.onclick = () => pickLora(catalog?.loraChoices ?? catalog?.loras ?? [], row.dataset.name, (value) => { setName(value); changed(); });
  strength.value = slider.value = initial.strength ?? 1;
  slider.oninput = () => { strength.value = slider.value; };
  strength.oninput = () => { slider.value = strength.value; };
  remove.onclick = () => { row.remove(); changed(); };
  stack.append(row);
}

export function chooseAdapter(stack, catalog, beforeAdd) {
  pickLora(catalog.loraChoices ?? catalog.loras, null, (name) => {
    beforeAdd?.();
    addAdapter(stack, catalog, { name });
    stack.dispatchEvent(new Event("input", { bubbles: true }));
    stack.lastElementChild.querySelector(".adapter-name").focus();
  });
}

export function readAdapters(stack) {
  return Array.from(stack.children, (row) => ({
    name: row.dataset.name, strength: row.querySelector("input[type=number]").valueAsNumber, enabled: true,
  }));
}

function setupFinishClip(getCatalog, getClip, finishClip) {
  const upscalePrompt = "Preserve the subjects’ appearance, movement, camera motion, lighting and background. Enhance fine details and keep textures consistent across frames.";
  const dialog = $("#finish-clip-dialog"), form = $("#finish-clip-form"), fields = form.elements;
  const stack = $("#finish-loras"), error = $("#finish-error");
  const size = $("#finish-size");
  size.onchange = () => {
    $("#finish-custom").hidden = !!size.value;
    if (size.value) [fields.width.value, fields.height.value] = size.value.split(",");
  };
  for (const range of [fields.steps, fields.denoise]) range.oninput = () => showSlider(range);
  const submit = form.querySelector("[type=submit]"), close = form.querySelector("[data-close]");
  const fill = (select, items, preferred) => {
    select.replaceChildren(...items.map((name) => new Option(name, name)));
    if (items.includes(preferred)) select.value = preferred;
  };
  let clip;
  const { method, fps } = fields;
  function showHint() {
    const catalog = getCatalog(), hints = [];
    if (method.value === "derope") hints.push("Derope re-samples fast motion and keeps the original audio. This can take more time and memory.");
    else if (!catalog.deropeSchedulers.length) hints.push("Derope requires ComfyUI-MAINodes.");
    if (fps.value !== "24") hints.push("RIFE VFI may download rife49.pth on first use." + (fps.value === "60" ? " 60 fps needs more memory." : ""));
    if (!catalog.rife) hints.push("Interpolation requires RIFE VFI and the Arcshift timing node.");
    $("#finish-hint").hidden = !hints.length;
    $("#finish-hint").textContent = hints.join(" ");
  }
  fps.onchange = showHint;
  method.onchange = () => {
    const catalog = getCatalog(), derope = method.value === "derope", onlyRife = method.value === "rife";
    $("#finish-upscale").disabled = $("#finish-upscale").hidden = onlyRife;
    $("#finish-model").hidden = derope || catalog.latentUpscalers.length === 1;
    fields.upscaler.disabled = derope;
    fps.options[0].disabled = onlyRife;
    if (onlyRife && fps.value === "24") fps.value = "48";
    if (!onlyRife) {
      if (!fields.prompt.value || fields.prompt.value === upscalePrompt) fields.prompt.value = derope ? "" : upscalePrompt;
      if (size.options[0].dataset.original) size.remove(0);
      if (derope) {
        const original = new Option(`Original · ${clip.width} × ${clip.height}`, [clip.width, clip.height].join(","));
        original.dataset.original = "true";
        size.add(original, 0);
      }
      size.selectedIndex = 0;
      size.dispatchEvent(new Event("change"));
      fields.keepAudio.checked = true;
      fields.keepAudio.disabled = derope;
      fields.steps.min = derope ? 4 : 1;
      fields.steps.value = derope ? 8 : 4;
      fields.denoise.min = derope ? 0.05 : 0.01;
      fields.denoise.value = derope ? 0.5 : 0.42;
      fields.denoise.previousElementSibling.textContent = derope ? "Injection" : "Denoise";
      fields.steps.oninput(); fields.denoise.oninput();
      const schedulers = derope ? catalog.deropeSchedulers : catalog.schedulers;
      fill(fields.scheduler, schedulers, !derope && schedulers.includes("beta57") ? "beta57" : "beta");
    }
    showHint();
  };
  $("#finish-clip").onclick = () => {
    clip = getClip();
    if (!clip) return;
    const catalog = getCatalog();
    form.reset(); stack.replaceChildren(); error.hidden = true;
    fps.options[0].disabled = false;
    fps.value = "24";
    $("#copy-shot-prompt").hidden = !$("#prompt").value.trim();
    $("#copy-shot-prompt").onclick = () => { fields.prompt.value = $("#prompt").value; fields.prompt.focus(); };
    $("#finish-source").textContent = `${clip.image.filename} · ${clip.width} × ${clip.height} · ${seconds(clip.frames)}`;
    fields.width.min = fields.width.value = clip.width;
    fields.height.min = fields.height.value = clip.height;
    const sizes = [1.25, 1.5, 1.75, 2].map((scale) => {
      const [w, h] = [clip.width, clip.height].map((n) => Math.round(n * scale / 32) * 32);
      if (w > 4096 || h > 4096 || w * h > 16e6 || w * h === clip.width * clip.height) return null;
      return new Option(`${scale}× · ${w} × ${h} · ${(w * h / 1e6).toFixed(2)} MP`, [w, h].join(","));
    }).filter(Boolean);
    size.replaceChildren(...sizes, new Option("Custom dimensions", ""));
    fields.seed.value = clip.seed ?? "";
    fill(fields.upscaler, catalog.latentUpscalers);
    fill(fields.sampler, catalog.samplers, "lcm");
    $("#finish-add-lora").disabled = !(catalog.loraChoices ?? catalog.loras).length;
    method.options[0].disabled = !fields.upscaler.value || !catalog.nodes.includes("MiniMaxH3LatentUpscaleWithModel");
    method.options[1].disabled = !catalog.deropeSchedulers.length;
    method.options[2].disabled = fps.options[1].disabled = fps.options[2].disabled = !catalog.rife;
    method.selectedIndex = [...method.options].findIndex((option) => !option.disabled);
    submit.disabled = method.selectedIndex < 0 || !catalog.nodes.includes("ArcshiftH3TakeTiming");
    if (submit.disabled) {
      error.textContent = !catalog.nodes.includes("ArcshiftH3TakeTiming") ? "Restart ComfyUI through Arcshift to load the H3 finishing nodes."
        : "Place an H3 latent upscaler in models/latent_upscale_models and reconnect.";
      error.hidden = false;
      $("#finish-upscale").hidden = true; showHint();
    } else method.onchange();
    dialog.showModal();
  };
  $("#finish-add-lora").onclick = () => chooseAdapter(stack, getCatalog());
  dialog.addEventListener("cancel", (event) => { if (close.disabled) event.preventDefault(); });
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const values = Object.fromEntries(new FormData(form));
    for (const field of ["width", "height", "seed", "steps", "denoise", "fps"]) values[field] = values[field] ? Number(values[field]) : null;
    values.keepAudio = fields.keepAudio.checked;
    values.loras = readAdapters(stack);
    submit.disabled = close.disabled = error.hidden = true;
    try { await finishClip({ id: clip.id, ...values }); dialog.close(); }
    catch (failure) { error.textContent = failure.message; error.hidden = false; }
    finally { submit.disabled = close.disabled = false; }
  };
}

export function createVideoDirector({ read, store, preview, sync, currentId, renderSequence, getSettings, importClip, getCatalog, finishClip }) {
  setupClipImport(getSettings, importClip);
  const view = $("#video-view"), player = $("#preview-video");
  const strip = $("#sequence-clips"), selector = $("#sequence-select"), play = $("#sequence-play");
  const clips = new Map((read("clips", "video") ?? []).map((clip) => [clip.id, clip]));
  const hidden = new Set(read("hiddenCuts", "video") ?? []);
  const thumbnails = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      thumbnails.unobserve(target);
      target.onloadedmetadata = () => { target.currentTime = Math.min(1, target.duration / 2); };
      target.onerror = () => { target.hidden = true; target.parentElement.title += " · Preview unavailable"; };
      target.src = clips.get(target.parentElement.dataset.clip).image.url;
    }
  }, { root: strip });
  let director = read("view", "video") === "director";
  let leaf = read("sequence", "video"), path = [], playing;
  setupFinishClip(getCatalog, () => path.find((clip) => clip.id === currentId()), finishClip);
  const active = () => document.documentElement.hasAttribute("data-video-director");
  const takes = () => active() ? Number($("#video-takes input:checked").value) : 1;
  view.querySelector(`input[value="${director ? "director" : "standard"}"]`).checked = true;

  function stop() {
    playing = null;
    play.textContent = "Play all";
  }
  function highlight(id, state) {
    if (playing && playing !== id) stop();
    const clip = clips.get(id);
    const index = path.indexOf(clip);
    $("#clip-navigation").hidden = path.length < 2;
    $("#clip-position").value = index < 0 ? `${path.length} clips` : `Clip ${index + 1} / ${path.length}`;
    $("#clip-previous").disabled = index <= 0;
    $("#clip-next").disabled = index === path.length - 1;
    $("#finish-clip").hidden = !clip || !path.includes(clip);
    $("#finish-clip").disabled = !getCatalog();
    const phases = state?.phases ?? clip?.phases;
    const timings = $("#video-timings");
    timings.hidden = !phases;
    if (phases) {
      const entries = Object.entries(phases);
      const elapsed = entries.reduce((sum, [, ms]) => sum + ms, 0);
      timings.querySelector("summary").textContent = `Generation · ${(elapsed / 1000).toFixed(1)} s`
        + (clip ? ` · ${clip.frames} new / ${clip.available} total frames` : "");
      timings.querySelector("p").replaceChildren(...entries.map(([name, ms]) => {
        const phase = document.createElement("span");
        phase.textContent = `${name} ${(ms / 1000).toFixed(1)} s`;
        phase.style.setProperty("--share", (100 * ms / (elapsed || 1)) + "%");
        return phase;
      }));
    }
    for (const button of strip.children) {
      const selected = id === button.dataset.clip;
      button.setAttribute("aria-pressed", String(selected));
      if (selected) {
        const x = button.offsetLeft;
        if (x < strip.scrollLeft || x + button.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = x;
      }
    }
  }
  $("#clip-previous").onclick = () => show(path[path.indexOf(clips.get(currentId())) - 1]);
  $("#clip-next").onclick = () => show(path[path.indexOf(clips.get(currentId())) + 1]);
  player.addEventListener("timeupdate", () => {
    if (!active() || !player.duration) return;
    strip.querySelector('[aria-pressed="true"]')?.style.setProperty("--played", (100 * player.currentTime / player.duration) + "%");
  });
  function show(clip, autoplay = false) {
    if (!clip) return;
    if (autoplay) playing = clip.id;
    else stop();
    if (clip.id !== currentId()) preview({ id: clip.id, panel: "video", fromHistory: true, seed: clip.seed,
      state: { status: "saved", images: [clip.image], canContinueVideo: true, clip } });
    if (autoplay) {
      play.textContent = "Stop";
      player.currentTime = 0;
      player.play().catch(() => { if (playing === clip.id) stop(); });
    }
  }
  function render() {
    if (!active()) return;
    thumbnails.disconnect();
    const parents = new Set([...clips.values()].map((item) => item.parent));
    const leaves = [...clips.values()].filter((item) => !parents.has(item.id) && !hidden.has(item.id));
    $("#sequence-clear").hidden = !leaves.length;
    $("#sequence-restore").hidden = ![...hidden].some((id) => clips.has(id));
    if (!clips.has(leaf) || parents.has(leaf) || hidden.has(leaf)) leaf = leaves.at(-1)?.id;
    selector.replaceChildren(...leaves.map((clip, i) => {
      const option = new Option(`Cut ${i + 1}`, clip.id);
      option.title = clip.image.filename;
      return option;
    }));
    selector.hidden = !leaves.length;
    selector.value = leaf;
    selector.title = clips.get(leaf)?.image.filename ?? "";
    path = [];
    for (let item = clips.get(leaf); item && !path.includes(item); item = clips.get(item.parent)) path.unshift(item);
    let total = 0;
    strip.replaceChildren(...path.map((clip, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.clip = clip.id;
      button.style.setProperty("--clip-width", Math.max(132, Math.min(288, clip.frames * 1.6)) + "px");
      button.title = `${clip.image.filename} · ${seconds(total)} · ${clip.seed == null ? "Imported" : "Seed " + clip.seed}`;
      const video = document.createElement("video");
      video.preload = "metadata"; video.muted = true; video.playsInline = true;
      const start = document.createElement("time");
      start.textContent = [Math.floor(total / 1440), Math.floor(total / 24) % 60, total % 24]
        .map((n) => String(n).padStart(2, "0")).join(":");
      start.title = "Start · minutes, seconds, frames";
      thumbnails.observe(video);
      const number = document.createElement("strong"), duration = document.createElement("span");
      number.textContent = `Clip ${i + 1}`;
      duration.textContent = seconds(clip.frames);
      button.append(video, start, number, duration);
      button.onclick = () => show(clip);
      total += clip.frames;
      return button;
    }));
    strip.hidden = play.hidden = !path.length;
    $("#sequence-render").hidden = path.length < 2;
    $("#sequence-empty").hidden = !!path.length;
    $("#sequence-duration").value = total ? seconds(total) : "";
    highlight(currentId());
  }
  function activate(video) {
    document.documentElement.toggleAttribute("data-video-director", video && director);
    if (active()) render();
    else { stop(); thumbnails.disconnect(); strip.replaceChildren(); }
  }
  view.addEventListener("change", (event) => {
    director = event.target.value === "director";
    store("view", director ? "director" : "standard", "video");
    activate(true); sync();
  });
  function setCleared(clear) {
    if (playing) { player.pause(); stop(); }
    hidden.clear();
    if (clear) for (const id of clips.keys()) hidden.add(id);
    else leaf = read("sequence", "video");
    store("hiddenCuts", [...hidden], "video");
    render();
  }
  $("#sequence-clear").onclick = () => setCleared(true);
  $("#sequence-restore").onclick = () => setCleared(false);
  selector.onchange = () => {
    leaf = selector.value;
    store("sequence", leaf, "video");
    render(); show(path.at(-1));
  };
  play.onclick = () => {
    if (playing) { player.pause(); stop(); }
    else show(path[0], true);
  };
  $("#sequence-render").onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await renderSequence(leaf); }
    finally { button.disabled = false; }
  };
  player.addEventListener("ended", () => {
    if (!playing) return;
    const next = path.findIndex((clip) => clip.id === playing) + 1;
    if (next && path[next]) show(path[next], true);
    else stop();
  });
  player.addEventListener("error", stop);
  $("#video-takes").onchange = sync;
  const time = $("#shot-time");
  time.oninput = () => showSlider(time, " s");
  $("#insert-time").onclick = () => {
    insertDirection(`At 00:${time.valueAsNumber.toFixed(3).padStart(6, "0")},`);
  };

  const context = $("#continuation-context"), method = $("#continuation-transition");
  const duration = $("#continue-video-duration"), seed = $("#continuation-seed");
  function updateTiming() {
    const frames = Number(context.value);
    duration.max = maxExtension(frames);
    showSlider(duration, " s");
    const added = extensionFrames(duration.valueAsNumber, frames) - frames;
    $("#continuation-timing").textContent = duration.validity.valid
      ? `Adds ${seconds(added)} at 24 fps. Samples ${frames + added} frames and removes the ${frames} context frames.` : `Choose 1 to ${duration.max} seconds.`;
    $("#continuation-method").textContent = {
      native: "Uses the previous picture and sound as guides. Keeps the original model and references.",
      lock: "Experimental. Holds the full video context fixed and guides sound from the previous clip.",
      blend: "Experimental. Render MP4 replaces the last part of the previous shot with the new transition. Clip previews keep the original cut.",
    }[method.value];
  }
  context.onchange = method.onchange = duration.oninput = updateTiming;
  const stack = $("#continuation-loras");
  const add = $("#continuation-add"), reset = $("#continuation-reset");
  let edited = false;
  function countAdapters() {
    $("#continuation-count").textContent = stack.childElementCount + (edited ? " · Custom" : " · From clip");
    const catalog = getCatalog();
    add.disabled = !(catalog?.loraChoices ?? catalog?.loras)?.length || stack.childElementCount >= 64;
    reset.disabled = !edited;
  }
  function markEdited() { edited = true; countAdapters(); }
  stack.oninput = markEdited;
  add.onclick = () => chooseAdapter(stack, getCatalog());
  function configure(id, nodes) {
    reset.onclick = () => {
      stack.replaceChildren();
      for (const lora of clips.get(id)?.loras ?? []) {
        addAdapter(stack, getCatalog(), lora);
      }
      edited = false;
      countAdapters();
    };
    reset.onclick();
    const available = clips.get(id)?.available ?? 39;
    context.replaceChildren(...VIDEO_CONTEXTS.filter((n) => n <= available).map((n) => new Option(`${n} frames · ${seconds(n)}`, n)));
    context.value = "39";
    method.value = "native";
    for (const option of method.options) option.disabled = option.value !== "native" && !nodes?.includes("ArcshiftH3MaskedContext");
    method.title = method.options[1].disabled ? "Restart ComfyUI through Arcshift to load the experimental transitions." : "";
    seed.value = "";
    updateTiming();
  }
  return {
    activate, highlight, configure, takes,
    path: () => path,
    restoreClips(completed) {
      const added = completed.filter((clip) => !clips.has(clip.id));
      if (!added.length) return;
      for (const clip of added) clips.set(clip.id, clip);
      leaf = added.at(-1).id;
      store("sequence", leaf, "video");
      render();
    },
    continuation: () => ({ ...(edited && { loras: readAdapters(stack) }), contextFrames: Number(context.value), transition: method.value, seed: seed.value ? seed.valueAsNumber : null }),
  };
}
