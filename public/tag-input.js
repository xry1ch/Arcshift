export function createTagInput({ input, add, list, status, validate, parse = text => [text], label, onChange }) {
  let items = [];

  function notice(message = "") {
    status.textContent = message;
    status.hidden = !message;
  }
  function sync() {
    add.disabled = input.disabled || !input.value.trim();
  }
  function render() {
    list.replaceChildren(...items.map((item, index) => {
      const chip = document.createElement("li");
      chip.className = "character-trait-chip";
      const text = label ? label(item) : document.createElement("span");
      if (!label) text.textContent = item;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "tag-remove";
      remove.setAttribute("aria-label", "Remove " + item);
      remove.onclick = () => {
        if (input.disabled) return;
        items.splice(index, 1);
        render();
        onChange?.();
        notice(`Removed ${item}.`);
        const buttons = list.querySelectorAll(".tag-remove");
        (buttons[index] || buttons[index - 1] || input).focus();
      };
      chip.append(text, remove);
      return chip;
    }));
    sync();
  }
  function commit() {
    const text = input.value.trim();
    if (!text) return true;
    const next = [...items];
    const seen = new Set(items.map(item => item.toLowerCase()));
    for (const item of parse(text)) {
      if (seen.has(item.toLowerCase())) continue;
      seen.add(item.toLowerCase());
      next.push(item);
    }
    const error = validate(next);
    if (error) { notice(error); return false; }
    input.value = "";
    sync();
    if (next.length === items.length) { notice("Already added."); return true; }
    items = next;
    render();
    onChange?.();
    notice();
    return true;
  }
  input.oninput = () => { sync(); notice(); };
  input.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); commit(); }
  };
  add.onclick = () => { commit(); input.focus(); };

  return {
    get values() { return items; },
    reset(values) { items = [...values]; input.value = ""; notice(); render(); },
    setDisabled(disabled) { input.disabled = disabled; sync(); },
    commit,
  };
}
