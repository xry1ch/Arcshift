export const GRADE_GROUPS = {
  Light: [
    ["exposure", "Exposure (EV)", -3, 3, 0.05], ["brightness", "Brightness"], ["contrast", "Contrast"],
    ["highlights", "Highlights"], ["shadows", "Shadows"], ["whites", "Whites"], ["blacks", "Blacks"],
    ["gamma", "Gamma", 0.25, 3, 0.05, 1],
  ],
  Color: [
    ["warmth", "Temperature"], ["tint", "Tint"], ["saturation", "Saturation"], ["vibrance", "Vibrance"],
    ["hue", "Hue (°)", -180, 180], ["red", "Red gain"], ["green", "Green gain"], ["blue", "Blue gain"],
  ],
  Toning: [
    ["shadowWarmth", "Shadow temperature"], ["shadowTint", "Shadow tint"],
    ["lightWarmth", "Highlight temperature"], ["lightTint", "Highlight tint"],
    ["fade", "Matte fade", 0, 100], ["vignette", "Vignette", 0, 100],
  ],
};
export const GRADE_FIELDS = [["mix", "Intensity (%)", 0, 100, 1, 100], ...Object.values(GRADE_GROUPS).flat()]
  .map(([key, label, min = -100, max = 100, step = 1, initial = 0]) => ({ key, label, min, max, step, initial }));
const neutral = Object.fromEntries(GRADE_FIELDS.map(f => [f.key, f.initial]));
export const GRADE_PRESETS = Object.fromEntries(Object.entries({
  Original: {},
  Balanced: { contrast: 10, shadows: 14, highlights: -12, vibrance: 20 },
  "Golden hour": { warmth: 34, lightWarmth: 35, shadowTint: 12, exposure: 0.15, fade: 12, vibrance: 16 },
  "Teal & gold": { shadowWarmth: -52, shadowTint: -24, lightWarmth: 60, contrast: 21, saturation: -8, vignette: 20 },
  "Daylight": { exposure: 0.2, warmth: -10, highlights: -28, shadows: 24, vibrance: 34 },
  "Soft film": { fade: 40, highlights: -16, lightWarmth: 18, saturation: -22, shadowWarmth: -15 },
  "Night blue": { exposure: -0.5, warmth: -36, shadowWarmth: -40, contrast: 18, vignette: 44, saturation: -16 },
  "Rose": { tint: 22, shadowTint: 42, highlights: -18, lightWarmth: 22, fade: 26 },
  "Desert": { warmth: 26, blue: -22, contrast: 26, fade: 20, saturation: -36, vignette: 28 },
  "Chrome": { contrast: 26, saturation: -44, highlights: -24, shadows: 12, warmth: -15 },
  "Noir": { saturation: -100, contrast: 34, blacks: -8, whites: 10, vignette: 56 },
  "Silver": { saturation: -100, shadows: 24, highlights: -12, fade: 24, gamma: 1.1 },
}).map(([name, values]) => [name, { ...neutral, ...values }]));

export function gradeName(grade) {
  return Object.keys(GRADE_PRESETS).find(name => GRADE_FIELDS.every(({ key }) =>
    key === "mix" || GRADE_PRESETS[name][key] === grade[key])) || "Custom";
}

const clamp = x => Math.max(0, Math.min(1, x));
// Compile the same transfer curves and RGB transform for the canvas and ComfyUI.
export function compileGrade(g) {
  const curves = [];
  for (let i = 0; i < 256; i++) {
    const x = i / 255, dark = (1 - x) ** 2, light = x ** 2;
    let y = (x * 2 ** g.exposure - 0.5) * 2 ** (g.contrast / 100) + 0.5 + g.brightness / 200;
    y += (g.shadows * dark + g.highlights * light) / 300 + (g.blacks * dark ** 4 + g.whites * light ** 4) / 400;
    y = clamp(y) ** (1 / g.gamma);
    y += (0.6 - y) * g.fade / 250;
    const warm = (g.warmth + g.shadowWarmth * dark + g.lightWarmth * light) / 600;
    const tint = (g.tint + g.shadowTint * dark + g.lightTint * light) / 800;
    curves.push(...[y * (1 + g.red / 150) + warm + tint, y * (1 + g.green / 150) - tint,
      y * (1 + g.blue / 150) - warm + tint].map(c => Math.round(clamp(c) * 65535)));
  }
  // Rotate chroma around the luminance axis, preserving neutral grays.
  const angle = g.hue * Math.PI / 180, sat = 1 + g.saturation / 100;
  const cos = sat * Math.cos(angle), sin = sat * Math.sin(angle);
  const matrix = [[], [], []];
  for (const [i, Y] of [0.2126, 0.7152, 0.0722].entries()) {
    const u = (Number(i === 2) - Y) / 1.8556, v = (Number(i === 0) - Y) / 1.5748;
    const r = Y + 1.5748 * (v * cos + u * sin), b = Y + 1.8556 * (u * cos - v * sin);
    matrix[0].push(r);
    matrix[1].push((Y - 0.2126 * r - 0.0722 * b) / 0.7152);
    matrix[2].push(b);
  }
  return { curves, matrix, vibrance: g.vibrance / 100, mix: g.mix / 100, vignette: g.vignette / 100 };
}

export function paintGrade(source, output, grade) {
  const { curves, matrix: [R, G, B], vibrance, mix, vignette } = compileGrade(grade);
  const { data, width, height } = source;
  const pixels = output.data;
  for (let y = 0, p = 0; y < height; y++) {
    const dy = ((y + 0.5) / height - 0.5) ** 2;
    for (let x = 0; x < width; x++, p += 4) {
      const a = curves[data[p] * 3] / 65535, b = curves[data[p+1] * 3 + 1] / 65535, c = curves[data[p+2] * 3 + 2] / 65535;
      const r = R[0]*a + R[1]*b + R[2]*c, g = G[0]*a + G[1]*b + G[2]*c, blue = B[0]*a + B[1]*b + B[2]*c;
      const luma = 0.2126*r + 0.7152*g + 0.0722*blue;
      const boost = vibrance * Math.max(0, 1 - (Math.max(r, g, blue) - Math.min(r, g, blue)));
      const gain = 1 - vignette * 4 * (dy + ((x + 0.5) / width - 0.5) ** 2) ** 2;
      pixels[p] = data[p] * (1-mix) + 255 * mix * clamp((r + (r-luma)*boost) * gain);
      pixels[p+1] = data[p+1] * (1-mix) + 255 * mix * clamp((g + (g-luma)*boost) * gain);
      pixels[p+2] = data[p+2] * (1-mix) + 255 * mix * clamp((blue + (blue-luma)*boost) * gain);
      pixels[p+3] = 255;
    }
  }
}
