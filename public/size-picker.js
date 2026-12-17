const $ = (selector) => document.querySelector(selector);
const orientation = (w, h) => w * 9 === h * 21 ? "21:9" : w === h ? "Square" : w > h ? "Landscape" : "Portrait";

export function setupSizePicker() {
  const dialog = $("#size-picker"), direction = $("#size-direction"), choices = $("#size-choices");
  const custom = $("#size-custom");
  let select, options;

  function choose(value) {
    dialog.close();
    if (value || select.id === "finish-size") {
      select.value = value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (!value) {
      const field = select.id === "finish-size" ? $("#finish-custom input") : select.nextElementSibling.querySelector("input");
      field.focus();
      field.select();
    }
  }
  custom.onclick = () => choose("");

  function render() {
    const filter = direction.querySelector(":checked").value;
    choices.replaceChildren();
    for (const { option, w, h } of options) {
      if (!direction.hidden && orientation(w, h) !== filter) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.value = option.value;
      button.setAttribute("aria-pressed", String(option.selected));
      const shape = document.createElement("i");
      shape.style.setProperty("--w", 44 * w / Math.max(w, h) + "px");
      shape.style.setProperty("--h", 44 * h / Math.max(w, h) + "px");
      const title = document.createElement("b");
      title.textContent = option.value.includes(":") ? option.value : `${w} × ${h}`;
      const detail = document.createElement("small");
      const tag = select.id === "finish-size" ? option.text.split(" · ")[0]
        : /recommended/.test(option.text) ? "Recommended" : /Default/.test(option.text) ? "Default" : "";
      detail.textContent = option.value.includes(":") ? filter : [`${(w * h / 1e6).toFixed(2)} MP`, tag].filter(Boolean).join(" · ");
      title.append(detail);
      button.append(shape, title);
      button.onclick = () => choose(option.value);
      choices.append(button);
    }
  }
  direction.onchange = render;
  function update(control) {
    const text = control.selectedOptions[0]?.text || "Custom dimensions";
    control.previousElementSibling.textContent = text.replace(/ \(recommended\)| · Default/, "");
  }
  for (const control of document.querySelectorAll(".canvas-size select, .ratio-size select, #finish-size")) {
    if (control.closest(".canvas-size")) {
      for (const width of [672, 896, 1120, 1344, 1568, 1792]) {
        const height = width * 9 / 21;
        control.add(new Option(`${width} × ${height}`, `${width},${height}`));
      }
    }
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = (control.id || "aspect-ratio") + "-open";
    trigger.className = "size-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    control.before(trigger);
    control.hidden = true;
    control.addEventListener("change", () => update(control));
    trigger.onclick = () => {
      select = control;
      options = [...select.options].filter((option) => option.value).map((option) => {
        const [w, h] = option.value.split(/[,:]/).map(Number);
        return { option, w, h };
      });
      if (select.dataset.setting !== "ratio") options.sort((a, b) => a.w * a.h - b.w * b.h);
      $("#size-title").textContent = select.dataset.setting === "ratio" ? "Aspect ratio" : "Resolution";
      custom.hidden = select.dataset.setting === "ratio";
      direction.hidden = select.id === "finish-size";
      const current = options.find(({ option }) => option.selected);
      const fields = select.closest(".canvas-size")?.querySelectorAll("input");
      const active = current ? orientation(current.w, current.h) : fields ? orientation(fields[0].valueAsNumber, fields[1].valueAsNumber) : "Landscape";
      direction.querySelector(`input[value="${active}"]`).checked = true;
      render();
      dialog.showModal();
      (choices.querySelector('[aria-pressed="true"]') || choices.firstChild || custom).focus();
    };
  }
  return update;
}
