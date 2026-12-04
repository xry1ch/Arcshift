export function createCompletionSound(isEnabled) {
  let context;
  async function unlock() {
    if (!isEnabled() || !globalThis.AudioContext) return;
    try {
      context ||= new AudioContext();
      if (context.state === "suspended") await context.resume();
    } catch {}
  }
  function notify(entry, state) {
    if (state.status !== "approval" && !(entry.autoApprove && state.status === "saved")) return;
    const alreadyReady = entry.soundNotified || ["approval", "saved"].includes(entry.state.status);
    entry.soundNotified = true;
    if (alreadyReady || entry.cancelRequested || !isEnabled() || context?.state !== "running") return;
    try {
      for (const [index, frequency] of [660, 880].entries()) {
        const oscillator = context.createOscillator(), gain = context.createGain();
        const start = context.currentTime + 0.02 + index * 0.16;
        oscillator.type = "sine"; oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.3, start + 0.015);
        gain.gain.linearRampToValueAtTime(0, start + 0.15);
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.start(start); oscillator.stop(start + 0.16);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      }
    } catch {}
  }
  return { unlock, notify };
}
