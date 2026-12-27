const $ = selector => document.querySelector(selector);

export function setupSoundtrack({ api, queueJob, autoApproveEnabled, current, switchVersion }) {
  const dialog = $("#soundtrack-dialog"), form = $("#soundtrack-form"), fields = form.elements;
  const error = $("#soundtrack-error");
  let sourceId;

  function refresh() {
    const enabled = fields.level.valueAsNumber > 0;
    fields.description.disabled = !enabled;
    for (const radio of fields.mode) radio.disabled = !enabled;
    form.querySelector("output").value = fields.level.value + "%";
    $("#soundtrack-hint").textContent = !enabled ? "Voice only. All background sound will be removed."
      : fields.mode.value === "motion" ? "Match effects to movement. Visible speakers can trigger extra voices."
      : "Keep speech in focus with quiet ambience. Describe a setting or leave it blank for room tone.";
  }

  $("#open-soundtrack").onclick = () => {
    const job = current(), player = $("#preview-video");
    player.pause();
    if (sourceId !== job.id) form.reset();
    sourceId = job.id;
    const duration = Number.isFinite(player.duration) ? player.duration : 0;
    $("#soundtrack-source").textContent = [job.state.images[0].filename, duration && duration.toFixed(1) + " s",
      duration > 8 && "Full video · processed in sections"].filter(Boolean).join(" · ");
    error.hidden = true;
    refresh();
    dialog.showModal();
  };
  $("#compare-audio").onchange = event => switchVersion(event.target.value === "original");
  form.oninput = refresh;
  dialog.oncancel = event => { if (form.inert) event.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    form.inert = error.hidden = true;
    try {
      const job = await api("/api/video/enhance-audio", { id: sourceId, autoApprove: autoApproveEnabled(), level: fields.level.valueAsNumber / 100,
        followMotion: fields.mode.value === "motion", description: fields.description.value });
      dialog.close();
      queueJob(job);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally { form.inert = false; }
  };
}
