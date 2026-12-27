import { createSettingsModels } from "./settings-models.js";
import { createSettingsPreferences } from "./settings-preferences.js";

export function createAppSettings({
  dialog, api, appearance, animate, syncSelectionIndicator, refresh, openSetup,
  soundToggle, onPreferencesChange,
}) {
  const find = (selector) => dialog.querySelector(selector);
  const nav = find(".app-settings-nav");
  const tabs = [...nav.querySelectorAll('[role="tab"]')];
  const panelFor = (tab) => find("#" + tab.getAttribute("aria-controls"));
  const generalPanel = find("#app-settings-general");
  const appearancePanel = find("#app-settings-appearance");
  const queuePanel = find("#app-settings-queue");
  const memoryPanel = find("#app-settings-memory");
  const storagePanel = find("#app-settings-storage");
  const loraPanel = find("#app-settings-loras");
  const editablePanels = [generalPanel, appearancePanel, queuePanel, memoryPanel, storagePanel, loraPanel];
  const status = find("#app-settings-status");
  const cancel = find("#app-settings-cancel");
  const close = find("#app-settings-close");
  const save = find("#app-settings-save");
  const reconnect = find("#app-settings-reconnect");
  const wizard = find("#app-settings-wizard");
  const wizardHint = find("#app-settings-wizard-hint");
  const wizardDescription = wizardHint.textContent;
  const hardware = [...dialog.querySelectorAll("[data-app-hardware]")];
  const gib = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  let activeTab = tabs[0], saved, baseline, connection, saving = false, session = 0;
  const models = createSettingsModels({ panel: find("#app-settings-models"), api, onChange: refresh });
  const preferences = createSettingsPreferences({
    generalPanel, appearancePanel, queuePanel, memoryPanel, loraPanel, storagePanel, api,
    previewTheme: (theme) => appearance?.preview(theme),
    onChange: () => { report(""); syncActions(); },
  });

  function report(message, tone = "") {
    status.textContent = message;
    status.dataset.tone = tone;
  }

  function dirtyFields() {
    if (!baseline) return {};
    return Object.fromEntries(Object.entries(preferences.collect()).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(baseline[key])));
  }

  function syncActions() {
    const dirty = Object.keys(dirtyFields()).length > 0;
    save.disabled = saving || !dirty;
    wizard.disabled = saving || dirty || !connection?.connected || !saved;
    wizardHint.textContent = dirty ? "Save your changes before opening setup."
      : connection && !connection.connected ? "Connect to ComfyUI to open setup." : wizardDescription;
    close.disabled = cancel.disabled = saving;
    cancel.textContent = dirty ? "Cancel" : "Close";
    for (const panel of editablePanels) panel.inert = !saved || saving;
  }

  function renderConnection(info) {
    connection = info;
    syncActions();
    const state = info.connected ? "connected" : "offline";
    find("#app-settings-connection").dataset.state = state;
    find("#app-settings-connection-label").textContent = info.connected ? "Connected" : "Offline";
    for (const [selector, value] of [["#app-settings-installation", info.installation], ["#app-settings-comfy-url", info.comfyUrl]]) {
      const field = find(selector);
      field.textContent = value || "Unavailable";
      field.title = value || "";
    }
  }

  function showScan(scan, version) {
    if (!dialog.open || version !== session) return;
    const summary = find("#app-settings-civitai-status");
    summary.hidden = !scan || !saved.autoFillLoras;
    if (summary.hidden) return;
    const progress = scan.running ? `Checking LoRAs… ${scan.checked} of ${scan.total}`
      : scan.failed ? "Scan interrupted" : `Scan complete · ${scan.checked} checked`;
    summary.textContent = `${progress} · ${scan.updated} updated${scan.errors ? " · " + scan.errors + " errors" : ""}`;
    if (scan.running) setTimeout(async () => {
      if (!dialog.open || version !== session || !saved.autoFillLoras) return;
      showScan(await api("/api/loras/scan").catch(() => null), version);
    }, 1500);
  }

  async function loadHardware() {
    const version = session, info = connection;
    for (const field of hardware) field.textContent = "—";
    if (!info?.connected) return;
    try {
      const { hardware: specs } = await api("/api/setup/hardware", undefined, 8000);
      if (!dialog.open || version !== session || info !== connection) return;
      for (const field of hardware) {
        const value = specs[field.dataset.appHardware];
        field.textContent = typeof value === "number" ? `${gib.format(value / 1024 ** 3)} GiB` : value || "Unavailable";
      }
    } catch { /* Hardware is optional when this ComfyUI installation cannot report it. */ }
  }

  function selectTab(tab) {
    if (activeTab === tab) return;
    const distance = tabs.indexOf(tab) > tabs.indexOf(activeTab) ? 12 : -12;
    activeTab = tab;
    for (const button of tabs) {
      const active = button === tab;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      panelFor(button).hidden = !active;
    }
    syncSelectionIndicator(nav);
    const panel = panelFor(tab);
    panel.scrollTop = 0;
    animate(panel, { opacity: .24, translate: narrow.matches ? `${distance}px 0` : `0 ${distance}px` }, 310);
    if (panel.id === "app-settings-models") void models.load();
    if (panel.id === "app-settings-comfy") void loadHardware();
  }

  for (const tab of tabs) tab.addEventListener("click", () => selectTab(tab));
  const narrow = matchMedia("(max-width: 640px)");
  const orientTabs = () => nav.setAttribute("aria-orientation", narrow.matches ? "horizontal" : "vertical");
  orientTabs();
  narrow.addEventListener("change", orientTabs);
  nav.addEventListener("keydown", (event) => {
    const previous = narrow.matches ? "ArrowLeft" : "ArrowUp";
    const next = narrow.matches ? "ArrowRight" : "ArrowDown";
    if (![previous, next, "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = tabs.indexOf(activeTab);
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (index + (event.key === previous ? -1 : 1) + tabs.length) % tabs.length;
    selectTab(tabs[target]);
    tabs[target].focus();
  });

  const discard = document.getElementById("settings-discard");
  wizard.addEventListener("click", () => {
    if (wizard.disabled) return;
    dialog.close();
    openSetup({ ...connection, ...saved });
  });
  discard.addEventListener("close", () => {
    if (discard.returnValue === "discard") dialog.close();
  });
  function dismiss() {
    if (saving) return;
    if (!Object.keys(dirtyFields()).length) return dialog.close();
    discard.returnValue = "";
    discard.showModal();
  }
  close.addEventListener("click", dismiss);
  cancel.addEventListener("click", () => { if (!saving) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
  });
  dialog.addEventListener("close", () => appearance?.preview(appearance.current));

  reconnect.addEventListener("click", async () => {
    const version = session;
    reconnect.disabled = true;
    find("#app-settings-connection").dataset.state = "checking";
    find("#app-settings-connection-label").textContent = "Checking connection…";
    try {
      const info = await api("/api/setup", undefined, 5000);
      if (!dialog.open || version !== session) return;
      renderConnection(info);
      void loadHardware();
      void refresh();
    } catch (failure) {
      if (!dialog.open || version !== session) return;
      renderConnection({ ...connection, connected: false });
      void loadHardware();
      report(failure.message, "error");
    } finally { if (version === session) reconnect.disabled = false; }
  });

  save.addEventListener("click", async () => {
    const changes = dirtyFields();
    if (saving || !Object.keys(changes).length) return;
    saving = true;
    syncActions();
    report("Saving settings…");
    try {
      let blocked = false;
      if (changes.desktopNotifications && globalThis.Notification?.permission !== "granted") {
        try { blocked = await Notification.requestPermission() !== "granted"; }
        catch { blocked = true; }
        if (blocked) {
          delete changes.desktopNotifications;
          preferences.syncPermission();
        }
      }
      const { soundEnabled, ...request } = changes;
      const result = Object.keys(request).length ? await api("/api/settings", request) : {};
      saved = { ...saved, ...result, soundEnabled: soundEnabled ?? soundToggle.checked };
      if (result.theme) appearance?.save(result.theme);
      preferences.show(saved);
      baseline = preferences.collect();
      if (changes.loraFolders || changes.storage) void refresh();
      try {
        if (changes.visibleWorkspaces) changes.startupWorkspace = saved.startupWorkspace;
        await onPreferencesChange(changes);
        if (changes.autoFillLoras === false) find("#app-settings-civitai-status").hidden = true;
        if (blocked) report((Object.keys(changes).length ? "Other changes saved. " : "") + "Notification permission was not granted.", "error");
        else report(changes.autoFillLoras ? "Changes saved. Restart Arcshift to scan your LoRAs." : "Changes saved.", "success");
      } catch { report("Could not apply all settings in this browser.", "error"); }
    } catch (failure) { report(failure.message, "error"); }
    finally { saving = false; syncActions(); }
  });

  return {
    async open() {
      if (dialog.open) return;
      const version = ++session;
      saved = baseline = connection = null;
      reconnect.disabled = true;
      renderConnection({ connected: false });
      find("#app-settings-connection").dataset.state = "checking";
      find("#app-settings-connection-label").textContent = "Checking connection…";
      syncActions();
      report("Loading settings…");
      dialog.showModal();
      syncSelectionIndicator(nav);
      activeTab.focus();
      if (panelFor(activeTab).id === "app-settings-models") void models.load();
      try {
        const [info, storage] = await Promise.all([api("/api/setup", undefined, 5000), api("/api/setup/storage", undefined, 8000)]);
        if (!dialog.open || version !== session) return;
        if (info.theme) appearance?.save(info.theme);
        saved = { ...info, ...storage, theme: info.theme || appearance?.current || "midnight", soundEnabled: soundToggle.checked };
        preferences.show(saved);
        baseline = preferences.collect();
        renderConnection(info);
        showScan(info.loraScan, version);
        if (panelFor(activeTab).id === "app-settings-comfy") void loadHardware();
        report("");
      } catch (failure) {
        if (dialog.open && version === session) {
          renderConnection({ connected: false });
          report(failure.message, "error");
        }
      } finally {
        if (version === session) {
          reconnect.disabled = false;
          syncActions();
        }
      }
    },
  };
}
