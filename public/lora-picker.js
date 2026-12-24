import { clipboardImage, isImageFile, prepareCover } from "./image-input.js";
import { createTagInput } from "./tag-input.js";

const $ = (selector) => document.querySelector(selector);
const normalized = (name) => name.replaceAll("\\", "/").toLowerCase();
export const loraTitle = (name) => name.split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt|pth|bin|sft|pkl)$/i, "");
const coverUrl = (id) => id && "/api/loras/cover?id=" + encodeURIComponent(id);
const endpoint = "/api/loras";
let api, openEditor, syncFolderBar;
let normalizeNames = true;

export function setNormalizeLoraNames(enabled) {
  normalizeNames = enabled;
}

function libraryTitle(name) {
  const title = loraTitle(name);
  if (!normalizeNames) return title;
  return title.toLowerCase().replace(/[\s_]+/g, " ").trim().replace(/(^| )\p{L}/gu, (letter) => letter.toUpperCase()) || title;
}

function report(element, message = "") {
  element.textContent = message;
  element.hidden = !message;
}

function words(value) {
  return [...new Set(value.split(/[,\n]/).map(s => s.trim()).filter(Boolean))];
}

function triggerCopier(hint) {
  const instructions = hint.textContent;
  let timer;
  return async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      hint.textContent = "Copied";
    } catch { hint.textContent = "Copy failed"; }
    clearTimeout(timer);
    timer = setTimeout(() => { hint.textContent = instructions; }, 1350);
  };
}

function triggerButton(word, copy) {
  const button = $("#lora-trigger").content.firstElementChild.cloneNode(true);
  button.querySelector("span").textContent = word;
  button.title = "Copy " + word;
  button.onclick = () => copy(word);
  return button;
}

let library;
function refreshWords(entries) {
  library = entries;
  for (const item of document.querySelectorAll(".lora-words")) {
    item.hidden = !entries[item.dataset.path]?.triggerWords;
  }
}

export function loraWords(name) {
  const item = $("#lora-words").content.firstElementChild.cloneNode(true);
  const path = item.dataset.path = normalized(name);
  if (!library) {
    library = {};
    api(endpoint).then(refreshWords).catch(() => { library = null; });
  }
  item.hidden = !library[path]?.triggerWords;
  const icon = item.querySelector(".lora-tags"), card = item.querySelector("[popover]");
  const list = card.querySelector(".lora-words-list"), all = card.querySelector("button");
  const copy = triggerCopier(card.querySelector("[role=status]"));
  icon.setAttribute("aria-label", "Trigger words · " + loraTitle(name));
  icon.popoverTargetElement = card;
  card.onbeforetoggle = (event) => {
    if (event.newState !== "open") return;
    const tags = words(library[path].triggerWords);
    list.replaceChildren(...tags.map(word => triggerButton(word, copy)));
    all.hidden = tags.length < 2;
    all.onclick = () => copy(tags.join(", "));
  };
  let timer;
  function show() {
    clearTimeout(timer);
    if (!card.matches(":popover-open")) card.showPopover({ source: icon });
  }
  item.onpointerenter = (event) => { if (event.pointerType !== "touch") show(); };
  item.onpointerleave = () => {
    timer = setTimeout(() => {
      if (!item.querySelector(":focus-visible")) card.hidePopover();
    }, 180);
  };
  icon.onfocus = (event) => {
    if (!card.contains(event.relatedTarget) && icon.matches(":focus-visible")) show();
  };
  item.onfocusout = (event) => {
    if (!item.contains(event.relatedTarget)) card.hidePopover();
  };
  return item;
}

export function setupLoraPicker(request, deleted, syncSelectionIndicator) {
  api = request;
  const editor = $("#lora-editor"), confirmation = $("#lora-confirm");
  const bar = $("#lora-folder-bar"), tabs = $("#lora-folders");
  const left = $("#lora-scroll-left"), right = $("#lora-scroll-right");
  function scrollButtons() {
    left.disabled = tabs.scrollLeft <= 1;
    right.disabled = tabs.scrollLeft + tabs.clientWidth >= tabs.scrollWidth - 1;
  }
  left.onclick = () => tabs.scrollBy(-tabs.clientWidth * 0.8, 0);
  right.onclick = () => tabs.scrollBy(tabs.clientWidth * 0.8, 0);
  tabs.onscroll = scrollButtons;
  syncFolderBar = (resize = false) => {
    if (bar.hidden) return;
    if (resize) {
      left.hidden = right.hidden = true;
      left.hidden = right.hidden = tabs.scrollWidth <= tabs.clientWidth;
    }
    tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    syncSelectionIndicator(tabs);
    scrollButtons();
  };
  new ResizeObserver(() => syncFolderBar(true)).observe(bar);
  const file = $("#lora-file"), preview = $("#lora-cover img"), clear = $("#lora-clear");
  const error = editor.querySelector(".error-message"), deleteError = confirmation.querySelector(".error-message");
  const url = $("#lora-url");
  const input = $("#lora-triggers"), all = $("#lora-copy-all");
  const hint = $("#lora-trigger-hint"), instructions = hint.textContent;
  const copyText = triggerCopier(hint);
  const status = $("#lora-import-status"), load = $("#lora-import"), next = $("#lora-next-cover");
  const save = editor.querySelector("[type=submit]");
  let serial = 0, timer, nextIndex, autoWords, autoCover;
  let name, cover, savedCover, changed;

  function showCover(src) {
    preview.hidden = clear.hidden = !src;
    $("#lora-cover span").hidden = !!src;
    if (src) preview.src = src;
    else preview.removeAttribute("src");
  }
  const triggers = createTagInput({
    input, add: $("#lora-trigger-add"), list: $("#lora-trigger-list"), status: $("#lora-trigger-status"),
    parse: words,
    label: word => triggerButton(word, copyText),
    validate: items => items.join(", ").length > input.maxLength ? "Trigger words can contain up to 4096 characters in total." : "",
    onChange() { autoWords = false; all.hidden = !triggers.values.length; },
  });
  function setTriggers(value) {
    triggers.reset(words(value || ""));
    all.hidden = !triggers.values.length;
  }
  all.onclick = () => copyText(triggers.values.join(", "));
  function stopImport() {
    clearTimeout(timer);
    serial++;
    save.disabled = load.disabled = next.disabled = false;
  }
  function resetImport() {
    stopImport();
    next.hidden = true;
    load.hidden = !/^https?:\/\/(?:www\.)?civitai\.com\/models\/[1-9]\d*(?:[/?#]|$)/i.test(url.value.trim());
    status.textContent = load.hidden ? "Paste a Civitai link to fill in the cover and trigger words." : "";
  }
  async function importDetails(changeCover = false) {
    stopImport();
    const current = serial;
    save.disabled = load.disabled = next.disabled = true;
    status.textContent = "Reading Civitai…";
    try {
      const data = await api(endpoint + "/civitai", { url: url.value.trim(), name, index: changeCover ? nextIndex : 0 });
      if (current !== serial) return;
      if (!changeCover && !input.value.trim() && (!triggers.values.length || autoWords)) {
        setTriggers(data.triggerWords);
        autoWords = true;
      }
      const replaceCover = changeCover || autoCover || preview.hidden;
      nextIndex = replaceCover && data.cover ? (data.index + 1) % data.count : 0;
      next.hidden = !data.cover || (replaceCover && data.count < 2);
      next.textContent = replaceCover ? "Next cover" : "Use Civitai cover";
      if (data.cover && replaceCover) {
        const bytes = Uint8Array.from(atob(data.cover.data), c => c.charCodeAt(0));
        const image = await prepareCover(new Blob([bytes], { type: data.cover.type }));
        if (current !== serial) return;
        cover = image;
        autoCover = true;
        showCover(cover);
      }
      const info = ["Civitai", data.version];
      if (!data.cover) info.push("No cover available");
      else if (replaceCover) info.push(`Cover ${data.index + 1} of ${data.count}`);
      if (!data.triggerWords) info.push("No trigger words listed");
      status.textContent = info.join(" · ");
    } catch (failure) {
      if (current === serial) status.textContent = failure.message;
    } finally { if (current === serial) stopImport(); }
  }
  url.oninput = () => {
    resetImport();
    if (autoWords && !input.value.trim()) setTriggers("");
    if (autoCover) { cover = undefined; autoCover = false; showCover(savedCover); }
    if (!load.hidden) {
      save.disabled = true;
      timer = setTimeout(importDetails, 400);
    }
  };
  load.onclick = () => importDetails();
  next.onclick = () => importDetails(true);
  editor.onclose = () => { if (!editor.open) { stopImport(); changed = null; } };
  openEditor = (path, entry, update) => {
    name = path;
    changed = update;
    cover = undefined;
    $("#lora-editor-name").textContent = name;
    url.value = entry.url || "";
    hint.textContent = instructions;
    setTriggers(entry.triggerWords);
    autoWords = autoCover = false;
    resetImport();
    savedCover = coverUrl(entry.cover);
    showCover(savedCover);
    report(error);
    editor.showModal();
  };
  async function run(dialog, target, action) {
    const form = dialog.querySelector("form");
    if (form.inert) return;
    form.inert = true;
    report(target);
    try { await action(); }
    catch (failure) { report(target, failure.message); }
    finally { form.inert = false; }
  }
  for (const dialog of [editor, confirmation]) dialog.oncancel = (event) => {
    if (dialog.querySelector("form").inert) event.preventDefault();
  };
  const upload = (read) => run(editor, error, async () => {
    const image = await prepareCover(await read());
    resetImport();
    autoCover = false;
    cover = image;
    showCover(cover);
  });
  $("#lora-cover").onclick = () => file.click();
  file.onchange = () => {
    const image = file.files[0];
    if (image) upload(() => image);
    file.value = "";
  };
  $("#lora-paste").onclick = () => upload(clipboardImage);
  editor.onpaste = (event) => {
    const image = [...event.clipboardData.files].find(isImageFile);
    if (!image) return;
    event.preventDefault();
    event.stopPropagation();
    upload(() => image);
  };
  clear.onclick = () => { resetImport(); autoCover = false; cover = null; showCover(null); report(error); };
  editor.onsubmit = (event) => {
    event.preventDefault();
    if (save.disabled || !triggers.commit()) return;
    run(editor, error, async () => {
      const { entry } = await api(endpoint, { action: "save", name, cover, triggerWords: triggers.values.join(", "), url: url.value.trim() });
      editor.close();
      changed(entry);
    });
  };
  $("#lora-delete").onclick = () => {
    $("#lora-delete-path").textContent = "models/loras/" + name.replaceAll("\\", "/");
    report(deleteError);
    confirmation.showModal();
  };
  confirmation.onsubmit = (event) => {
    event.preventDefault();
    run(confirmation, deleteError, async () => {
      await api(endpoint, { action: "delete", name, confirm: name });
      confirmation.close();
      editor.close();
      deleted(name);
      changed(null);
    });
  };
}

export async function pickLora(choices, current, onPick) {
  const dialog = $("#lora-dialog"), search = $("#lora-search"), options = $("#lora-options");
  const bar = $("#lora-folder-bar"), tabs = $("#lora-folders");
  const error = $("#lora-library-error"), template = $("#lora-card");
  dialog.querySelector(".heading-label").textContent = current ? "Replace LoRA" : "Add LoRA";
  search.value = "";
  search.readOnly = true;
  report(error);
  let entries = {}, editable = true;
  const cards = new Map();
  let sorted, folder = null;
  function sortChoices() {
    sorted = choices.map((name) => {
      const path = normalized(name);
      return { name, path, folder: path.substring(0, path.lastIndexOf("/")), searchPath: path.replace(/[\s_]+/g, "_") };
    });
    const favorite = ({ path }) => entries[path]?.favorite ? 1 : 0;
    sorted.sort((a, b) => favorite(b) - favorite(a));
  }
  function renderFolders() {
    const groups = new Map();
    for (const item of sorted) {
      if (!groups.has(item.folder)) {
        const parts = item.name.split(/[\\/]/).slice(0, -1);
        groups.set(item.folder, { key: item.folder, parts, count: 0 });
      }
      groups.get(item.folder).count++;
    }
    tabs.replaceChildren();
    bar.hidden = groups.size < 2;
    if (bar.hidden || !groups.has(folder)) folder = null;
    if (bar.hidden) {
      options.removeAttribute("role");
      options.removeAttribute("aria-labelledby");
      return;
    }
    const folders = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    // Omit the shared parent when Settings already limits the library to a subtree.
    let depth = 0;
    while (folders.every(({ parts }) => parts[depth] && parts[depth].toLowerCase() === folders[0].parts[depth].toLowerCase())) depth++;
    folders.unshift({ key: null, count: sorted.length });
    options.setAttribute("role", "tabpanel");
    for (const [index, { key, parts, count }] of folders.entries()) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.id = "lora-folder-" + index;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", options.id);
      const title = document.createElement("span"), total = document.createElement("small");
      const path = parts?.slice(depth).join(" / ");
      title.textContent = key === null ? "All" : !path ? "Root" : /^(all|root)$/i.test(path) ? path + "/" : path;
      tab.title = parts?.join(" / ") || title.textContent;
      total.textContent = count;
      total.setAttribute("aria-hidden", "true");
      tab.append(title, total);
      tab.onclick = () => {
        folder = key;
        selectFolder(tab);
        render();
        tab.focus({ preventScroll: true });
      };
      tabs.append(tab);
    }
    selectFolder(tabs.children[folders.findIndex(item => item.key === folder)], true);
  }
  function selectFolder(selected, resize = false) {
    for (const tab of tabs.children) {
      tab.setAttribute("aria-selected", String(tab === selected));
      tab.tabIndex = tab === selected ? 0 : -1;
    }
    options.setAttribute("aria-labelledby", selected.id);
    syncFolderBar(resize);
  }
  function cardFor(name) {
    if (cards.has(name)) return cards.get(name);
    const card = template.content.firstElementChild.cloneNode(true);
    const button = card.querySelector(".lora-option"), star = card.querySelector(".lora-favorite");
    const manage = card.querySelector(".lora-manage"), link = card.querySelector("a");
    const entry = entries[normalized(name)] || {}, title = libraryTitle(name);
    if (current && normalized(name) === normalized(current)) button.setAttribute("aria-current", "true");
    button.title = name;
    button.setAttribute("aria-label", name);
    button.querySelector("strong").textContent = title;
    button.querySelector("small").textContent = name.split(/[\\/]/).slice(0, -1).join(" / ") || "LoRAs";
    button.querySelector(".sr-only").textContent = name;
    const art = button.querySelector(".lora-art");
    if (entry.cover) {
      const image = art.querySelector("img");
      image.src = coverUrl(entry.cover);
      image.hidden = false;
    } else {
      const words = title.split(/[\s._-]+/).filter(Boolean);
      art.firstElementChild.textContent = ((words[0]?.[0] || "") + (words[1]?.[0] || words[0]?.[1] || "")).toUpperCase();
      art.style.setProperty("--hue", [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 0));
    }
    button.onclick = () => { dialog.close(); onPick(name); };
    function update(next, selector) {
      entries[normalized(name)] = next;
      refreshWords(entries);
      cards.delete(name);
      sortChoices();
      if (!next) renderFolders();
      render(name, selector);
    }
    star.disabled = manage.disabled = !editable;
    star.setAttribute("aria-pressed", !!entry.favorite);
    star.title = entry.favorite ? "Remove from favorites" : "Add to favorites";
    star.setAttribute("aria-label", star.title + " · " + title);
    star.onclick = async () => {
      report(error);
      star.disabled = true;
      try {
        const { entry: saved } = await api(endpoint, { action: "favorite", name, favorite: !entry.favorite });
        if (dialog.open && dialog.onclose === close) update(saved, ".lora-favorite");
      } catch (failure) { star.disabled = false; report(error, failure.message); }
    };
    manage.title = "Manage LoRA";
    manage.setAttribute("aria-label", "Manage " + title);
    manage.onclick = () => openEditor(name, entry, (next) => update(next, ".lora-manage"));
    if (entry.url) {
      link.href = entry.url;
      link.hidden = false;
      link.title = "Open " + link.hostname;
      link.setAttribute("aria-label", link.title + " · " + title);
    }
    cards.set(name, card);
    return card;
  }
  function render(focusName, control) {
    const terms = normalized(search.value.trim()).replace(/_+/g, "_").split(/\s+/);
    const matches = sorted.filter(item => (folder === null || item.folder === folder)
      && terms.every(term => item.searchPath.includes(term)));
    const results = document.createDocumentFragment();
    for (const { name } of matches) results.append(cardFor(name));
    const focus = focusName && cards.get(focusName)?.querySelector(control);
    $("#lora-results").value = matches.length + (matches.length === 1 ? " LoRA" : " LoRAs");
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.textContent = choices.length ? "No matching LoRAs." : "No LoRAs found. Check your LoRA folders in Settings.";
      results.append(empty);
    }
    options.replaceChildren(results);
    if (!focus) options.scrollTop = 0;
    if (focus || !tabs.contains(document.activeElement)) (focus ?? search).focus();
  }
  function close() {
    if (dialog.open) return;
    search.oninput = dialog.onkeydown = dialog.onclose = null;
    tabs.replaceChildren();
    options.replaceChildren();
  }
  dialog.onclose = close;
  bar.hidden = true;
  options.replaceChildren();
  options.style.height = "";
  dialog.showModal();
  $("#lora-results").value = "Loading…";
  try { entries = await api(endpoint); refreshWords(entries); }
  catch (failure) { editable = false; report(error, failure.message); }
  if (!dialog.open || dialog.onclose !== close) return;
  search.readOnly = false;
  sortChoices();
  renderFolders();
  render();
  options.style.height = options.offsetHeight + "px";
  search.oninput = () => render();
  dialog.onkeydown = (event) => {
    if (tabs.contains(event.target)) {
      const tab = event.target;
      const next = { ArrowRight: tab.nextElementSibling || tabs.firstElementChild,
        ArrowLeft: tab.previousElementSibling || tabs.lastElementChild, Home: tabs.firstElementChild, End: tabs.lastElementChild }[event.key];
      if (next) { event.preventDefault(); next.click(); }
      if (event.key === "ArrowDown") { event.preventDefault(); options.querySelector(".lora-option")?.focus(); }
      return;
    }
    const field = event.target === search;
    if (!field && !event.target.matches(".lora-option")) return;
    const first = options.querySelector(".lora-option");
    if (field && event.key === "Enter" && !event.isComposing) { event.preventDefault(); first?.click(); return; }
    if (!first || (field && event.key !== "ArrowDown")) return;
    const columns = getComputedStyle(options).gridTemplateColumns.split(" ").length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = [...options.querySelectorAll(".lora-option")];
    const index = field ? 0 : buttons.indexOf(event.target) + step;
    (index < 0 ? search : buttons[index])?.focus();
  };
}
