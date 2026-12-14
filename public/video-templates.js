import { promptReferenceTags } from "./video-size.js";

const $ = (selector) => document.querySelector(selector);
const headings = { i2va: "Image · I2VA", t2va: "Text · T2VA", ref2va: "References · REF2VA", continuation: "Continuation" };

export function setupVideoTemplates({ api, read, store, videoMedia, mode }) {
  const menu = $("#video-templates"), list = $("#template-list"), form = $("#template-form");
  const save = $("#template-save"), name = $("#template-name"), remove = $("#template-remove");
  const preview = $("#template-text"), needs = $("#template-needs");
  let catalog, editor, context, entries, saved, favorites, deleting;

  function connect(id, field, getMode) {
    const trigger = $("#" + id + "-templates"), notice = $("#" + id + "-applied");
    const undo = notice.querySelector("button");
    let previous;
    function clear() { previous = null; notice.hidden = true; }
    function replace(text) {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
      field.setSelectionRange(text.length, text.length);
    }
    function apply(item) {
      menu.hidePopover();
      if (field.value === item.text) { field.focus(); return; }
      const before = field.value;
      replace(item.text);
      previous = { before, after: field.value, mode: getMode() };
      notice.querySelector("span").textContent = item.name + " applied";
      notice.hidden = false;
    }
    undo.onclick = () => { if (previous && !field.disabled) replace(previous.before); };
    field.addEventListener("input", clear);
    field.closest("dialog")?.addEventListener("close", clear);
    field.addEventListener("keydown", (event) => {
      if (previous && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
        event.preventDefault(); undo.click();
      }
    });
    trigger.onclick = () => {
      if (menu.matches(":popover-open")) return;
      // The popover has to be inside the open modal to keep its controls interactive.
      (trigger.closest("dialog") || document.body).append(menu);
      editor = { field, trigger, apply };
      context = getMode();
    };
    return () => {
      trigger.disabled = undo.disabled = field.disabled || !getMode();
      if (previous && (previous.mode !== getMode() || previous.after !== field.value)) clear();
      if (editor?.trigger === trigger && (trigger.disabled || getMode() !== context) && menu.matches(":popover-open")) menu.hidePopover();
    };
  }
  const main = connect("prompt", $("#prompt"), mode);
  const continuation = connect("continuation", $("#continue-video-prompt"), () => "continuation");

  function requirements(text) {
    if (context === "i2va") return { tags: ["First frame"], missing: videoMedia.hasSource() ? [] : ["First frame"] };
    const tags = promptReferenceTags(text);
    const available = context === "ref2va" ? videoMedia.referenceTags() : [];
    return { tags, missing: context === "continuation" ? [] : tags.filter((tag) => !available.includes(tag)) };
  }
  function describe(row, item) {
    list.querySelector("[data-preview]")?.removeAttribute("data-preview");
    row?.setAttribute("data-preview", "");
    preview.textContent = item.text;
    preview.scrollTop = 0;
    const { tags, missing } = requirements(item.text);
    needs.toggleAttribute("data-missing", !!missing.length);
    needs.textContent = missing.length ? "Needs " + missing.join(" ") : context === "continuation" ? "Selected clip" :
      tags.length ? "References ready" : context === "ref2va" ? "Any reference" : "Text only";
  }
  function persist() {
    store("templates." + context, { saved, favorites: [...favorites] }, "video");
  }
  function edit(item) {
    deleting = item;
    list.hidden = save.hidden = true;
    form.hidden = false;
    name.disabled = name.parentElement.hidden = !!item;
    name.value = "";
    name.setCustomValidity("");
    remove.hidden = !item;
    remove.textContent = item ? `Delete “${item.name}” from your templates?` : "";
    const submit = form.querySelector("[type=submit]");
    submit.textContent = item ? "Delete" : "Save";
    submit.className = item ? "deny-button" : "accept-button";
    describe(null, item || { text: editor.field.value });
    (item ? $("#template-cancel") : name).focus();
  }
  function render(selected) {
    list.hidden = save.hidden = false;
    form.hidden = true;
    list.replaceChildren();
    const builtIn = Object.entries(catalog?.[context] ?? {}).filter(([, text]) => typeof text === "string" && text.trim())
      .map(([name, text]) => ({ name, text }));
    entries = [...saved, ...builtIn];
    let first;
    for (const [heading, items] of [
      ["Favorites", entries.filter((item) => favorites.has(item.name))],
      ["My templates", saved.filter((item) => !favorites.has(item.name))],
      ["Built-in", builtIn.filter((item) => !favorites.has(item.name))],
    ]) {
      if (!items.length) continue;
      if (heading !== "Built-in" || first) {
        const title = document.createElement("h3");
        title.textContent = heading;
        list.append(title);
      }
      for (const item of items) {
        const row = $("#template-row").content.firstElementChild.cloneNode(true);
        const [star, use, trash] = row.querySelectorAll("button");
        const { tags, missing } = requirements(item.text);
        use.firstElementChild.textContent = use.title = item.name;
        use.lastElementChild.textContent = tags.map((tag) => tag.replace(/[<>]/g, "")).join(" · ");
        use.lastElementChild.toggleAttribute("data-missing", !!missing.length);
        use.setAttribute("aria-label", item.name);
        use.setAttribute("aria-describedby", "template-needs template-text");
        use.onclick = () => editor.apply(item);
        star.setAttribute("aria-label", "Favorite " + item.name);
        star.setAttribute("aria-pressed", String(favorites.has(item.name)));
        star.onclick = () => {
          if (favorites.has(item.name)) favorites.delete(item.name);
          else favorites.add(item.name);
          persist(); render(item.name);
        };
        trash.hidden = !saved.includes(item);
        trash.setAttribute("aria-label", "Delete " + item.name);
        trash.onclick = () => edit(item);
        row.onmouseenter = () => describe(row, item);
        row.addEventListener("focusin", () => describe(row, item));
        list.append(row);
        if (!first) { first = use; describe(row, item); }
        if (item.name === selected) star.focus();
      }
    }
    if (!builtIn.length) list.append("Could not load built-in templates. Reopen to retry.");
    if (!selected && first) {
      list.scrollTop = 0;
      if (menu.matches(":popover-open")) first.focus({ preventScroll: true });
      else first.autofocus = true;
    }
  }
  save.onclick = () => edit(null);
  name.oninput = () => name.setCustomValidity("");
  $("#template-cancel").onclick = () => render(deleting?.name);
  form.onsubmit = (event) => {
    event.preventDefault();
    const title = name.value.trim();
    if (deleting) {
      saved = saved.filter((item) => item !== deleting);
      favorites.delete(deleting.name);
    } else {
      if (!title || entries.some((item) => item.name.toLowerCase() === title.toLowerCase())) {
        name.setCustomValidity(title ? "Choose a different template name." : "Enter a template name.");
        name.reportValidity(); return;
      }
      saved.unshift({ name: title, text: editor.field.value });
    }
    persist(); render(deleting ? undefined : title);
  };
  function position() {
    if (!menu.matches(":popover-open")) return;
    const rect = editor.trigger.getBoundingClientRect();
    const top = rect.bottom + 6;
    const left = context === "continuation" ? rect.right - menu.offsetWidth : rect.left;
    menu.style.left = Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8)) + "px";
  }
  new ResizeObserver(position).observe(menu);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position);
  menu.addEventListener("beforetoggle", async (event) => {
    if (event.newState !== "open") return;
    const active = editor;
    $("#template-mode").textContent = headings[context];
    const library = read("templates." + context, "video");
    saved = Array.isArray(library?.saved) ? library.saved.filter((item) => typeof item?.name === "string" && typeof item.text === "string") : [];
    favorites = new Set(Array.isArray(library?.favorites) ? library.favorites : []);
    save.disabled = !editor.field.value.trim();
    save.title = save.disabled ? "Write a prompt first" : "Save this prompt as a template";
    if (!catalog?.[context]) {
      save.hidden = form.hidden = true;
      list.hidden = false;
      preview.textContent = needs.textContent = "";
      list.textContent = "Loading templates…";
      catalog = await api("/video-templates.json").catch(() => null);
      if (active !== editor || !menu.matches(":popover-open")) return;
    }
    render();
  });
  menu.onkeydown = (event) => {
    if (!list.contains(event.target) || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const rows = [...list.querySelectorAll(".template-use")];
    const current = rows.indexOf(event.target.closest(".template-row").querySelector(".template-use"));
    rows[(current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length].focus();
  };
  return { sync() { main(); continuation(); } };
}
