const normalized = (name) => name.replaceAll("\\", "/").toLowerCase();
export const loraTitle = (name) => name.split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt)$/i, "");

export function pickLora(choices, current, onPick) {
  const dialog = document.querySelector("#lora-dialog");
  const search = dialog.querySelector("#lora-search");
  const options = dialog.querySelector("#lora-options");
  dialog.querySelector(".heading-label").textContent = current ? "Replace LoRA" : "Add LoRA";
  search.value = "";
  function render() {
    const terms = normalized(search.value.trim()).split(/\s+/);
    const results = document.createDocumentFragment();
    for (const name of choices) {
      const path = normalized(name);
      if (!terms.every((term) => path.includes(term))) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "lora-option";
      if (current && path === normalized(current)) button.setAttribute("aria-current", "true");
      const title = document.createElement("strong"), folder = document.createElement("small");
      title.textContent = loraTitle(name);
      folder.textContent = name;
      button.append(title, folder);
      button.onclick = () => { dialog.close(); onPick(name); };
      results.append(button);
    }
    if (!results.childElementCount) {
      const message = document.createElement("p");
      message.className = "small-help";
      message.textContent = "No matching LoRAs.";
      results.append(message);
    }
    options.replaceChildren(results);
    options.scrollTop = 0;
  }
  search.oninput = render;
  dialog.onkeydown = (event) => {
    const field = event.target === search;
    if (!field && !event.target.matches(".lora-option")) return;
    if (event.key === "Enter" && field) {
      event.preventDefault();
      options.querySelector("button")?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? field ? options.querySelector("button") : event.target.nextElementSibling
        : field ? null : event.target.previousElementSibling ?? search;
      next?.focus();
    }
  };
  dialog.onclose = () => {
    search.oninput = dialog.onkeydown = dialog.onclose = null;
    options.replaceChildren();
  };
  render();
  dialog.showModal();
  search.focus();
}
