import { createMockComfy } from "./mock-comfy.mjs";
import { createApp } from "../server.mjs";

const mock = createMockComfy();
mock.server.listen(0, "127.0.0.1", () => {
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` });
  app.listen(3002, "127.0.0.1", () => console.log("Browser QA (simulated ComfyUI): http://127.0.0.1:3002"));
  const timer = setInterval(() => {
    for (const [id, job] of mock.jobs) if (job.status === "running") {
      if (job.graph.mask_preview) { job.status = "saved"; mock.startNext(); continue; }
      const steps = job.graph.sigmas?.inputs.steps || job.graph["2"]?.inputs.steps || 8;
      job.step = Math.min((job.step ?? 3) + 1, steps);
      mock.send({ type: "progress", data: { prompt_id: id, value: job.step, max: steps } });
      if (job.step === steps) job.status = "approval";
    }
  }, 1000);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
    clearInterval(timer);
    app.close(); app.closeAllConnections();
    for (const socket of mock.sockets) socket.destroy();
    mock.server.close(); mock.server.closeAllConnections();
  });
});
