export const vramOptions = ["off", "after-queue", "5", "15", "30"];

export function idleQueue(queue) {
  return Array.isArray(queue?.queue_running) && !queue.queue_running.length
    && Array.isArray(queue.queue_pending) && !queue.queue_pending.length;
}

// Arm once per Arcshift batch. ComfyUI's queue also includes work from other clients.
export function createVramRelease(comfy, busy) {
  let mode = "off", timer;

  function schedule(delay, idle = false) {
    clearTimeout(timer);
    const current = timer = setTimeout(async () => {
      const queue = await comfy("/queue").catch(() => null);
      if (current !== timer) return;
      if (!queue) return schedule(15_000);
      if (busy() || !idleQueue(queue)) return schedule(5_000);
      if (!idle && mode !== "after-queue") return schedule(Number(mode) * 60_000, true);
      timer = undefined;
      try { await comfy("/free", { unload_models: true, free_memory: true }); }
      catch (error) { console.warn("Could not free ComfyUI memory.", error.message); }
    }, delay);
    current.unref();
  }

  return {
    async configure(value) {
      mode = value;
      if (mode === "off") {
        clearTimeout(timer);
        timer = undefined;
      } else if (timer) schedule(1500);
      else {
        // Settings can be enabled or the server restarted during an existing batch.
        const queue = await comfy("/queue").catch(() => null);
        const hasWork = [queue?.queue_running, queue?.queue_pending].some((jobs) =>
          Array.isArray(jobs) && jobs.some((job) => job?.[3]?.framefield_panel));
        if (hasWork && mode === value && !timer) schedule(1500);
      }
    },
    submitted() {
      if (mode !== "off") schedule(1500);
    },
    queueChanged() {
      if (timer) schedule(1500);
    },
  };
}
