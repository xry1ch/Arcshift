import { GRADE_FIELDS, GRADE_GROUPS, GRADE_PRESETS, gradeName, paintGrade } from "./color-suite.js";

const $ = selector => document.querySelector(selector);
const timestamp = t => Math.floor(t / 60) + ":" + (Math.floor(t * 100) % 6000 / 100).toFixed(2).padStart(5, "0");

function histogram({ data }) {
  const ctx = $("#grade-scope").getContext("2d");
  const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < data.length; i += 4) {
    bins[0][data[i]]++;
    bins[1][data[i+1]]++;
    bins[2][data[i+2]]++;
  }
  const scale = 108 / Math.sqrt(Math.max(1, ...bins[0], ...bins[1], ...bins[2]));
  ctx.clearRect(0, 0, 512, 112);
  ctx.globalCompositeOperation = "screen";
  bins.forEach((levels, channel) => {
    ctx.fillStyle = ["#ff675cbb", "#6ae397bb", "#609bffcc"][channel];
    levels.forEach((count, i) => ctx.fillRect(i * 2, 112, 2, -Math.sqrt(count) * scale));
  });
}

function thumbnail(canvas, video, grade) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const w = canvas.width, h = canvas.height;
  const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
  const sw = w / scale, sh = h / scale;
  ctx.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  paintGrade(image, image, grade);
  ctx.putImageData(image, 0, 0);
}

export function createColorEditor(config, onChange) {
  const video = $("#post-source-video"), dialog = $("#grade-dialog"), open = $("#grade-open");
  const seek = $("#grade-seek"), frame = $("#grade-frame"), split = $("#grade-split");
  const canvas = $("#grade-canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
  const fields = $("#grade-fields"), tabs = $("#grade-tabs");
  let draft, original, corrected, pending, lastGrade;
  const presets = Object.entries(GRADE_PRESETS).map(([name, grade]) => {
    const button = document.createElement("button"), sample = document.createElement("canvas");
    sample.width = 144; sample.height = 80;
    button.type = "button";
    button.append(sample, name);
    button.onclick = () => { draft = { ...grade }; sync(); };
    $("#grade-presets").append(button);
    return { button, sample, grade, name };
  });
  const controls = GRADE_FIELDS.map(({ key, label, min, max, step, initial }) => {
    const row = document.createElement("div"), title = document.createElement("label");
    const range = document.createElement("input"), number = document.createElement("input");
    row.className = "grade-control";
    title.textContent = label;
    title.htmlFor = range.id = "grade-" + key + "-range";
    Object.assign(range, { type: "range", min, max, step });
    Object.assign(number, { type: "number", min, max, step, required: true });
    number.setAttribute("aria-label", label + " value");
    for (const input of [range, number]) {
      input.oninput = () => {
        if (!input.validity.valid) return;
        draft[key] = input.valueAsNumber;
        (input === range ? number : range).value = draft[key];
        schedule();
      };
    }
    number.onblur = () => { number.value = draft[key]; };
    range.ondblclick = () => { draft[key] = initial; sync(); };
    row.append(title, number, range);
    (key === "mix" ? $("#grade-mix") : fields).append(row);
    return { key, row, range, number };
  });
  function showGroup() {
    const group = GRADE_GROUPS[tabs.querySelector(":checked").value];
    for (const { key, row } of controls) row.hidden = key !== "mix" && !group.some(([id]) => id === key);
    fields.scrollTop = 0;
  }
  tabs.onchange = showGroup;
  function sync() {
    for (const { key, range, number } of controls) number.value = range.value = draft[key];
    schedule();
  }
  function compare() {
    if (!corrected) return;
    ctx.putImageData(corrected, 0, 0);
    split.hidden = !$("#grade-compare").checked;
    if (!split.hidden) {
      const x = Math.round(canvas.width * split.valueAsNumber / 100);
      ctx.putImageData(original, 0, 0, 0, 0, x, canvas.height);
      ctx.fillStyle = "white";
      ctx.fillRect(x, 0, 2, canvas.height);
    }
  }
  split.oninput = $("#grade-compare").onchange = compare;
  function schedule() {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = null;
      if (!dialog.open || !original) return;
      const name = gradeName(draft);
      $("#grade-name").textContent = name + " · " + draft.mix + "%";
      for (const p of presets) p.button.setAttribute("aria-pressed", p.name === name);
      paintGrade(original, corrected, draft);
      histogram(corrected);
      compare();
    });
  }
  function time() {
    for (const slider of [seek, frame]) {
      slider.value = video.currentTime;
      const text = timestamp(video.currentTime);
      slider.setAttribute("aria-valuetext", text);
      $("output[for=" + slider.id + "]").value = text;
    }
  }
  function capture() {
    if (video.readyState < 2 || video.seeking || !video.videoWidth || !config()?.grade) return;
    time();
    if (!dialog.open) {
      if (!frame.disabled) {
        lastGrade = config().grade;
        thumbnail(open.querySelector("canvas"), video, lastGrade);
      }
      return;
    }
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    $("#grade-picture").style.setProperty("--ratio", canvas.width / canvas.height);
    $("#grade-size").textContent = video.videoWidth + " × " + video.videoHeight;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    original = ctx.getImageData(0, 0, canvas.width, canvas.height);
    corrected = ctx.createImageData(canvas.width, canvas.height);
    for (const p of presets) thumbnail(p.sample, video, p.grade);
    schedule();
  }
  frame.oninput = seek.oninput = event => {
    video.pause();
    video.currentTime = event.target.valueAsNumber;
    time();
  };
  video.addEventListener("timeupdate", () => { if (!frame.disabled) time(); });
  for (const event of ["seeked", "pause", "loadeddata"]) video.addEventListener(event, capture);
  open.onclick = () => {
    video.pause();
    draft = { ...config().grade };
    dialog.showModal();
    showGroup();
    sync();
    capture();
  };
  $("#grade-reset").onclick = () => { draft = { ...GRADE_PRESETS.Original }; sync(); };
  $("#grade-apply").onclick = () => {
    const post = config();
    post.grade = { ...draft };
    post.effects.colorSuite = !!draft.mix && gradeName(draft) !== "Original";
    $('[data-setting="post.effects.colorSuite"]').checked = post.effects.colorSuite;
    dialog.close();
    onChange();
  };
  dialog.onclose = () => {
    original = corrected = draft = null;
    canvas.width = 1;
    capture();
  };
  function refresh() {
    const post = config();
    const available = post?.mediaType === "video" && video.hasAttribute("src");
    const canSeek = available && video.videoWidth && Number.isFinite(video.duration) && video.duration > 0;
    frame.disabled = !canSeek;
    open.disabled = !canSeek || video.readyState < 2 || video.seeking;
    if (canSeek) {
      frame.max = seek.max = video.duration;
      time();
      if (!dialog.open && lastGrade !== post.grade) capture();
    } else {
      frame.value = 0;
      $("output[for=grade-frame]").value = "—";
      open.querySelector("canvas").getContext("2d").clearRect(0, 0, 96, 54);
    }
    if (available) video.preload = post.effects.colorSuite ? "auto" : "metadata";
    $("#grade-hint").textContent = !available ? "Attach a video to choose a preview frame."
      : video.error ? "This browser cannot preview the video. Try an H.264 MP4."
      : !canSeek ? "Reading video…" : "Pick a frame to preview. Color applies to the whole video.";
  }
  for (const event of ["loadeddata", "durationchange", "seeking", "seeked", "error"]) video.addEventListener(event, refresh);
  return refresh;
}
