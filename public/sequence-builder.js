import { addAdapter, chooseAdapter, readAdapters } from "./video-director.js";
import { MAX_PLAN_CLIPS, MAX_VIDEO_SECONDS, VIDEO_CONTEXTS, extensionFrames, maxExtension, videoFrames, videoEnhanceSetting } from "./video-size.js";

const $ = (selector) => document.querySelector(selector);
const endpoint = "/api/video/plan";
const indexLabel = (index) => String(index + 1).padStart(2, "0");

export function setupSequenceBuilder({ api, getSettings, getCatalog, path, currentId, prepareVideo, videoEnhancement, stopped, onChange, report }) {
  const dialog = $("#plan-dialog"), form = $("#plan-form"), open = $("#plan-open");
  const source = $("#plan-source"), context = $("#plan-context"), transition = $("#plan-transition");
  const count = $("#plan-count"), duration = $("#plan-duration"), rows = $("#plan-rows"), add = $("#plan-add");
  const submit = $("#plan-submit"), end = $("#plan-end"), pause = $("#plan-pause"), resume = $("#plan-resume");
  const global = $("#plan-global"), alert = $("#plan-error");
  const enhance = $("#plan-enhance");
  let plan, editing, timer, request = 0, busy = false, profile, from, globalStack, reconnecting = false;
  const trimmed = [];
  count.max = MAX_PLAN_CLIPS;

  function display(next) {
    plan = next;
    $("#plan-progress").hidden = !plan;
    const running = plan?.job && !plan.paused;
    $("#plan-open-label").textContent = running && plan.mode === "auto" ? "Pause & edit" : "Sequence Builder";
    if (plan) {
      const total = plan.clips.length, done = plan.completed.length;
      const stage = done === total ? "Complete" : plan.paused ? plan.job ? "Pausing after this clip" : "Paused"
        : plan.mode === "auto" ? "Auto" : "Review";
      $("#plan-status").value = [stage, `Clip ${Math.min(done + 1, total)}/${total}`, plan.error].filter(Boolean).join(" · ");
      pause.hidden = !running || done + 1 === total;
      resume.hidden = !plan.paused || done === total;
    }
    onChange(plan);
  }

  function schedule() {
    clearTimeout(timer);
    if ((plan?.job || reconnecting) && !stopped()) timer = setTimeout(refresh, 1000);
  }
  async function refresh() {
    if (busy || stopped()) return;
    const ticket = ++request;
    try {
      const result = await api(endpoint + (plan && !reconnecting ? "?version=" + plan.version : ""));
      if (ticket !== request) return;
      reconnecting = false;
      if (!result.unchanged) display(result.plan);
    } catch (error) {
      if (ticket !== request) return;
      reconnecting = !error.status || error.status >= 500;
      if (plan) $("#plan-status").value = "Reconnecting… " + error.message;
    } finally { if (ticket === request) schedule(); }
  }
  async function command(action, fields = {}) {
    if (busy) return;
    ++request;
    busy = open.disabled = pause.disabled = resume.disabled = true;
    form.inert = true;
    const caption = submit.textContent;
    if (dialog.open) submit.textContent = action === "start" ? "Preparing…" : "Updating…";
    try {
      if (action === "start" && !fields.sourceId) await prepareVideo(fields.settings);
      const result = await api(endpoint, { action, version: plan?.version, ...fields }, 120_000);
      display(result.plan);
    } finally {
      busy = open.disabled = pause.disabled = resume.disabled = false;
      submit.textContent = caption;
      form.inert = false;
      schedule();
    }
  }
  function failed(error) {
    if (dialog.open) { alert.textContent = error.message; alert.hidden = false; }
    else report(error.message);
    void refresh();
  }
  pause.onclick = () => command("pause").catch(failed);
  resume.onclick = () => command("resume").catch(failed);
  dialog.oncancel = (event) => { if (busy) event.preventDefault(); };

  function stackEditor(container, label, initial) {
    const stack = document.createElement("div"), actions = document.createElement("div");
    stack.className = "plan-stack";
    actions.className = "module-heading";
    const plus = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "+ Add LoRA" });
    const mode = Object.assign(document.createElement("button"), { type: "button", className: "text-button adapter-mode" });
    const catalog = getCatalog();
    const choices = catalog?.loraChoices ?? catalog?.loras ?? [];
    const local = container !== global;
    let custom = !local || initial !== undefined;
    function update() {
      const count = custom ? stack.childElementCount : global.querySelectorAll(".adapter-row").length;
      label.textContent = !local ? count : !custom ? `Global · ${count}`
        : stack.childElementCount ? `Custom · ${stack.childElementCount}` : "Off for this clip";
      mode.hidden = !custom && !count;
      mode.textContent = custom ? "Reset to global" : "Customize";
      plus.disabled = !choices.length || count >= 64;
    }
    function fill(values) {
      stack.replaceChildren();
      for (const lora of values) addAdapter(stack, catalog, lora);
      update();
    }
    function customize() {
      if (custom) return;
      custom = true;
      fill(globalStack.read());
    }
    stack.oninput = (event) => {
      if (event.target !== stack) return;
      update();
      if (!local) updateStacks();
    };
    plus.onclick = () => chooseAdapter(stack, catalog, customize);
    actions.append(plus);
    if (local) {
      mode.onclick = () => {
        if (!custom) customize();
        else { custom = false; fill([]); }
      };
      actions.append(mode);
    }
    container.append(actions, stack);
    fill(initial ?? []);
    return {
      read: () => custom ? readAdapters(stack) : undefined,
      update,
    };
  }

  function setGlobal(values) {
    global.querySelectorAll(".plan-stack, .module-heading").forEach((el) => el.remove());
    globalStack = stackEditor(global, global.querySelector("span"), values);
  }
  function updateStacks() {
    for (const row of [...rows.querySelectorAll(".plan-row"), ...trimmed]) row.adapters.update();
  }

  function makeRow(clip) {
    const row = $("#plan-row").content.firstElementChild.cloneNode(true);
    row.querySelector("textarea").value = clip?.prompt ?? "";
    row.querySelector("input").value = clip?.duration ?? duration.value;
    const editor = row.querySelector(".plan-loras");
    row.adapters = stackEditor(editor, editor.querySelector("span"), clip?.loras);
    for (const button of row.querySelectorAll("[data-move]")) button.onclick = () => {
      const move = Number(button.dataset.move);
      if (!move) row.remove();
      else if (move < 0) rows.insertBefore(row, row.previousElementSibling);
      else rows.insertBefore(row.nextElementSibling, row);
      syncRows();
      if (move) button.focus();
    };
    return row;
  }

  function syncRows() {
    const total = rows.childElementCount;
    count.value = total;
    count.min = Math.min(total, from + 1);
    add.disabled = total >= MAX_PLAN_CLIPS;
    const frames = Number(context.value), max = maxExtension(frames);
    duration.max = !source.value && total === 1 ? MAX_VIDEO_SECONDS : max;
    if (duration.valueAsNumber > Number(duration.max)) duration.value = duration.max;
    let length = 0;
    Array.from(rows.children).forEach((row, i) => {
      const first = !source.value && !i;
      let seconds = plan?.clips[i]?.duration;
      if (i >= from) {
        const input = row.querySelector("input"), prompt = row.querySelector("textarea");
        input.max = first ? MAX_VIDEO_SECONDS : max;
        input.setAttribute("aria-label", `Clip ${i + 1} seconds`);
        prompt.setAttribute("aria-label", `Clip ${i + 1} prompt`);
        row.querySelector("strong").textContent = "Clip " + indexLabel(i);
        row.querySelector('[data-move="-1"]').setAttribute("aria-label", `Move clip ${i + 1} up`);
        row.querySelector('[data-move="1"]').setAttribute("aria-label", `Move clip ${i + 1} down`);
        row.querySelector('[data-move="0"]').setAttribute("aria-label", `Remove clip ${i + 1}`);
        row.querySelector('[data-move="-1"]').disabled = i === from;
        row.querySelector('[data-move="1"]').disabled = i === total - 1;
        row.querySelector('[data-move="0"]').disabled = total === from + 1;
        seconds = input.valueAsNumber;
      }
      length += first ? videoFrames(seconds) : extensionFrames(seconds, frames) - frames;
    });
    $("#plan-total").value = `${total} clip${total === 1 ? "" : "s"} · ${Number.isFinite(length) ? (length / 24).toFixed(2) + " s" : "—"}`;
    submit.hidden = total === from;
    submit.textContent = !plan ? "Generate sequence" : plan.paused || !plan.job ? "Resume sequence" : "Save changes";
  }

  function resize(value) {
    while (rows.childElementCount > value) {
      trimmed.push(rows.lastElementChild);
      rows.lastElementChild.remove();
    }
    while (rows.childElementCount < value) rows.append(trimmed.pop() ?? makeRow());
    syncRows();
  }
  count.onchange = () => { if (count.validity.valid) resize(count.valueAsNumber); };
  add.onclick = () => {
    resize(rows.childElementCount + 1);
    rows.lastElementChild.querySelector("textarea").focus();
  };
  duration.onchange = () => {
    if (!duration.validity.valid) return;
    for (const input of rows.querySelectorAll(".plan-fields > label input")) input.value = duration.value;
    syncRows();
  };
  rows.oninput = (event) => {
    if (event.target.matches(".plan-fields > label input")) syncRows();
  };
  context.onchange = syncRows;
  transition.onchange = () => {
    $("#plan-method").textContent = {
      native: "Each new clip uses the previous frames and audio as guides.",
      lock: "Keeps the previous frames fixed and uses the audio as a guide.",
      blend: "Blends the end of the previous clip into the next when rendering the final MP4.",
    }[transition.value];
  };
  source.onchange = () => {
    const clip = path().find((item) => item.id === source.value);
    const prompt = rows.querySelector("textarea");
    if (prompt && (prompt.value === "" || prompt.value === profile.prompt)) prompt.value = clip ? "" : profile.prompt;
    const available = clip?.available ?? Infinity;
    const previous = Number(context.value);
    context.replaceChildren(...VIDEO_CONTEXTS.filter((n) => n <= available).map((n) => new Option(n + " frames", n)));
    context.value = previous && previous <= available ? previous : 39;
    setGlobal(clip?.loras ?? profile.loras.filter((lora) => lora.enabled));
    updateStacks();
    syncRows();
  };
  function help() {
    $("#plan-help").textContent = form.elements.execution.value === "auto"
      ? "Auto approves and saves each clip before starting the next. Pause after any clip to edit the rest."
      : "Review each clip in Preview. Approve to continue, regenerate for another take or discard to pause.";
  }
  $("#plan-mode").onchange = help;

  function renderRows(offset) {
    from = offset;
    trimmed.length = 0;
    rows.replaceChildren();
    const clips = plan?.clips ?? [{ prompt: source.value ? "" : profile.prompt }, {}, {}];
    clips.forEach((clip, i) => {
      if (i >= from) return rows.append(makeRow(clip));
      const row = document.createElement("div");
      row.className = "plan-locked";
      const caption = document.createElement("span");
      caption.textContent = `${indexLabel(i)} · ${plan.completed[i] ? "Saved" : "Current"} · ${clip.prompt}`;
      row.append(caption);
      if (!plan.job) {
        const retry = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "Redo from here" });
        retry.onclick = () => { renderRows(i); rows.children[i].querySelector("textarea").focus(); };
        row.append(retry);
      }
      rows.append(row);
    });
    syncRows();
  }

  function show() {
    form.reset();
    editing = plan;
    profile = getSettings();
    enhance.checked = plan?.enhanceEnabled ?? profile[videoEnhanceSetting(profile)];
    alert.hidden = true;
    const mode = { t2va: "Text", i2va: "Image", ref2va: "References" }[profile.mode];
    source.replaceChildren(new Option(plan ? "Original input" : "Current input · " + mode, ""), ...path().map((clip, i) => new Option(`Clip ${i + 1} · ${clip.image.filename}`, clip.id)));
    if (plan?.sourceId && !path().some((c) => c.id === plan.sourceId)) source.add(new Option("Selected clip", plan.sourceId));
    source.value = plan ? plan.sourceId ?? "" : path().find((c) => c.id === currentId())?.id ?? "";
    context.replaceChildren(...VIDEO_CONTEXTS.map((n) => new Option(n + " frames", n)));
    context.value = plan?.contextFrames ?? 39;
    transition.replaceChildren(...Array.from($("#continuation-transition").options, (option) => new Option(option.text, option.value)));
    transition.value = plan?.transition ?? "native";
    transition.onchange();
    for (const option of transition.options) option.disabled = option.value !== "native" && !getCatalog()?.nodes.includes("ArcshiftH3MaskedContext");
    form.elements.execution.value = plan?.mode ?? "review";
    for (const input of [source, context, transition, ...form.elements.execution]) input.disabled = !!plan;
    duration.value = Math.min(profile.duration, maxExtension(Number(context.value)));
    help();
    end.hidden = !plan || !!plan.job;
    end.textContent = plan?.clips.length === plan?.completed.length ? "New sequence" : "End sequence";
    renderRows(plan ? plan.completed.length + Number(!!plan.job) : 0);
    if (plan) { setGlobal(plan.loras); updateStacks(); }
    else source.onchange();
    dialog.showModal();
    for (const pane of dialog.querySelectorAll("#plan-body, .plan-setup, .plan-clips")) pane.scrollTop = 0;
  }
  open.onclick = async () => {
    try {
      await refresh();
      if (dialog.open || busy) return;
      if (!getCatalog()) throw new Error("Reconnect to ComfyUI to plan a sequence.");
      if (plan?.job && !plan.paused && plan.mode === "auto") await command("pause");
      show();
    } catch (error) { failed(error); }
  };
  end.onclick = async () => {
    const done = plan.completed.length === plan.clips.length;
    try {
      await command("end");
      dialog.close();
      if (done) show();
    } catch (error) { failed(error); }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || submit.hidden) return;
    alert.hidden = true;
    const clips = Array.from(rows.querySelectorAll(".plan-row"), (row) => ({
      prompt: row.querySelector("textarea").value.trim(), duration: row.querySelector("input").valueAsNumber, loras: row.adapters.read(),
    }));
    try {
      // A paused shot may finish while its pending rows are being edited.
      const saved = editing?.paused && editing.job && plan?.completed.at(-1)?.id === editing.job.id && !plan.job;
      if (editing?.version !== plan?.version && !saved) throw new Error("Sequence changed. Reopen Sequence Builder.");
      const enhancement = videoEnhancement(enhance.checked);
      if (plan) await command(plan.paused || !plan.job ? "resume" : "update", { from, clips, loras: globalStack.read(), enhance: enhancement });
      else await command("start", { mode: form.elements.execution.value, sourceId: source.value || null,
        settings: { ...profile, [videoEnhanceSetting(profile)]: enhance.checked, enhanceSystemPrompt: enhancement.enhanceSystemPrompt },
        transition: transition.value, contextFrames: Number(context.value), loras: globalStack.read(), clips });
      dialog.close();
    } catch (error) { failed(error); }
  };
  return {
    refresh,
    hasNext: (id) => !plan?.paused && plan?.job?.id === id && plan.completed.length + 1 < plan.clips.length,
    canRegenerate: (id) => plan?.mode === "review" && plan.job?.id === id,
    regenerate: (requestId) => command("regenerate", { requestId }),
  };
}
