import { clipboardImage, isImageFile, prepareCover } from "./image-input.js";

const $ = (selector) => document.querySelector(selector);
const normalized = (name) => name.replaceAll("\\", "/").toLowerCase();
export const loraTitle = (name) => name.split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt|pth|bin|sft|pkl)$/i, "");
const coverUrl = (id) => id && "/api/loras/cover?id=" + encodeURIComponent(id);
const endpoint = "/api/loras";
let api, openEditor;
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

export function setupLoraPicker(request, deleted) {
  api = request;
  const editor = $("#lora-editor"), confirmation = $("#lora-confirm");
  const file = $("#lora-file"), preview = $("#lora-cover img"), clear = $("#lora-clear");
  const error = editor.querySelector(".error-message"), deleteError = confirmation.querySelector(".error-message");
  const url = $("#lora-url");
  let name, cover, changed;

  function showCover(src) {
    preview.hidden = clear.hidden = !src;
    $("#lora-cover span").hidden = !!src;
    if (src) preview.src = src;
    else preview.removeAttribute("src");
  }
  editor.onclose = () => { if (!editor.open) changed = null; };
  openEditor = (path, entry, update) => {
    name = path;
    changed = update;
    cover = undefined;
    $("#lora-editor-name").textContent = name;
    url.value = entry.url || "";
    showCover(coverUrl(entry.cover));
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
    cover = await prepareCover(await read());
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
  clear.onclick = () => { cover = null; showCover(null); report(error); };
  editor.onsubmit = (event) => {
    event.preventDefault();
    run(editor, error, async () => {
      const { entry } = await api(endpoint, { action: "save", name, cover, url: url.value.trim() });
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
  const error = $("#lora-library-error"), template = $("#lora-card");
  dialog.querySelector(".heading-label").textContent = current ? "Replace LoRA" : "Add LoRA";
  search.value = "";
  search.readOnly = true;
  report(error);
  let entries = {}, editable = true;
  const cards = new Map();
  let sorted;
  function sortChoices() {
    sorted = choices.map((name) => {
      const path = normalized(name);
      return { name, path, searchPath: path.replace(/[\s_]+/g, "_") };
    });
    const favorite = ({ path }) => entries[path]?.favorite ? 1 : 0;
    sorted.sort((a, b) => favorite(b) - favorite(a));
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
      cards.delete(name);
      sortChoices();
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
    const matches = sorted.filter(({ searchPath }) => terms.every((term) => searchPath.includes(term)));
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
    (focus ?? search).focus();
  }
  function close() {
    if (dialog.open) return;
    search.oninput = dialog.onkeydown = dialog.onclose = null;
    options.replaceChildren();
  }
  dialog.onclose = close;
  options.replaceChildren();
  options.style.height = "";
  dialog.showModal();
  $("#lora-results").value = "Loading…";
  try { entries = await api(endpoint); }
  catch (failure) { editable = false; report(error, failure.message); }
  if (!dialog.open || dialog.onclose !== close) return;
  search.readOnly = false;
  sortChoices();
  render();
  options.style.height = options.offsetHeight + "px";
  search.oninput = () => render();
  dialog.onkeydown = (event) => {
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
