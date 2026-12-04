(() => {
  const options = new Set(["midnight", "light", "retrowave"]);
  const preview = (value) => {
    if (options.has(value)) document.documentElement.dataset.theme = value;
  };
  let current = "midnight";
  preview(current);
  window.arcshiftTheme = {
    get current() { return current; },
    preview,
    save(value) {
      if (!options.has(value)) return;
      current = value;
      preview(current);
    },
  };
})();
