function showNotes(container, notes) {
  container.replaceChildren();
  let list;
  for (const line of notes.split(/\r?\n/)) {
    const text = line.trim().replace(/\*\*|`/g, "");
    if (!text || /^Full Changelog:/i.test(text) || /^#+\s+What['’]s (New|Changed)$/i.test(text)) continue;
    const bullet = /^[-*+]\s+/.test(text);
    if (!bullet) list = null;
    else if (!list) {
      list = document.createElement("ul");
      container.append(list);
    }
    const row = document.createElement(bullet ? "li" : /^#+ /.test(text) ? "h4" : "p");
    // Release Markdown is external input. Only the server-generated release link is interactive.
    row.textContent = text.replace(/^(?:[-*+]|#+)\s+/, "")
      .replace(/ in https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)$/, " (#$1)");
    (list ?? container).append(row);
  }
  if (!container.childElementCount) container.textContent = "No release notes were published for this version.";
}

export function setupUpdates({ api, restart, stopped }) {
  const button = document.querySelector("#github-link");
  const dialog = document.querySelector("#update-dialog");
  const action = dialog.querySelector("#update-action");
  const close = dialog.querySelector("#update-close");
  const status = dialog.querySelector("#update-status");
  let info;
  let busy = false;

  function feedback(tone, message, label) {
    status.dataset.tone = tone;
    status.querySelector("span").textContent = message;
    status.querySelector("path").setAttribute("d", {
      busy: "M17 10a7 7 0 1 1-7-7",
      success: "m3 10 5 5 9-10",
      available: "M10 2v11m-5-5 5 5 5-5M3 14v3h14v-3",
      error: "M10 6v5m0 3h.01M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
    }[tone]);
    action.disabled = tone === "busy";
    action.textContent = label;
  }

  function render() {
    const { latest, current, failed, blocked, installing, restartRequired } = info;
    button.toggleAttribute("data-update", Boolean(latest?.newer));
    button.title = restartRequired ? "Restart to finish updating Arcshift" : latest?.newer
      ? "Arcshift " + latest.version + " available" : "Arcshift updates and GitHub";
    button.setAttribute("aria-label", button.title);
    dialog.querySelector("h2").textContent = latest ? "Arcshift " + latest.version : "Arcshift updates";
    dialog.querySelector("#update-version").textContent = latest?.newer ? "Current version " + current : "Installed version " + current;
    dialog.querySelector("#update-notes").hidden = !latest;
    if (latest) {
      dialog.querySelector("#update-release").href = latest.url;
      showNotes(dialog.querySelector("#update-changes"), latest.notes);
    }
    close.textContent = restartRequired ? "Later" : "Close";
    if (restartRequired) feedback("success", "Update installed. Restart Arcshift and ComfyUI to use the new version.", "Restart now");
    else if (installing) feedback("busy", "Another tab is installing the update.", "Updating…");
    else if (failed) feedback("error", "Could not check GitHub for updates. Check your connection and try again.", "Retry");
    else if (!latest) feedback("available", "No stable release was found on GitHub.", "Check again");
    else if (!latest.newer) feedback("success", "You’re up to date.", "Check again");
    else if (blocked) feedback("available", blocked, "Check again");
    else feedback("available", "You can choose when to restart after installation.", "Update now");
  }

  async function check(force = false) {
    if (busy || stopped() || document.hidden) return;
    busy = true;
    feedback("busy", "Checking GitHub for updates…", "Checking…");
    try {
      info = await api("/api/update?details" + (force ? "&refresh" : ""), undefined, 6000);
      render();
      if (info.installing) setTimeout(() => check(), 2000);
    } catch {
      info = null;
      feedback("error", "Could not check for updates. Try again.", "Retry");
    } finally { busy = false; }
  }

  button.addEventListener("click", () => {
    dialog.showModal();
    if (!busy) void check();
  });
  action.addEventListener("click", async () => {
    if (busy) return;
    if (!info?.restartRequired && (!info?.latest?.newer || info.failed || info.blocked)) return check(true);
    busy = true;
    close.disabled = true;
    try {
      if (info.restartRequired) {
        feedback("busy", "Restarting Arcshift and ComfyUI. This tab will reload automatically.", "Restarting…");
        await restart(info.latest.version);
      } else {
        feedback("busy", "Downloading and installing the update. Keep Arcshift open.", "Updating…");
        await api("/api/update", { version: info.latest.version }, 180_000);
        info.restartRequired = true;
        render();
      }
    } catch (error) {
      if (info.restartRequired) feedback("error", error.status ? error.message : "Restart incomplete. Open Start Arcshift.bat to reconnect.", "Retry restart");
      else if (error.status === 409) {
        info = null;
        feedback("error", error.message, "Check again");
      } else feedback("error", error.message, "Retry");
    } finally {
      busy = false;
      close.disabled = false;
      if (dialog.open) close.focus();
    }
  });
  dialog.addEventListener("cancel", (event) => { if (close.disabled) event.preventDefault(); });
  const backgroundCheck = () => { if (!dialog.open || info?.installing) void check(); };
  document.addEventListener("visibilitychange", backgroundCheck);
  setInterval(backgroundCheck, 30 * 60_000);
  backgroundCheck();
}
