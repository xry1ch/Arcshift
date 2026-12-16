"""Run with portable Python to check Arcshift's Enhance node with a mock LM Studio server."""
import asyncio
import base64
import json
import sys
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from unittest.mock import patch

app = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(app.parents[1] / "ComfyUI"))
sys.dont_write_bytecode = True

from comfy.cli_args import args

args.cpu = True
import folder_paths
import nodes
import torch
from comfy import model_management
from PIL import Image
from utils.extra_config import load_extra_path_config


@contextmanager
def mock_lm(responses):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def reply(self):
            length = int(self.headers.get("Content-Length", 0))
            calls.append((self.path, json.loads(self.rfile.read(length)) if length else None))
            queue = responses.get(self.path)
            self.send_response(200 if queue else 404)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(queue.pop(0) if queue else {}).encode("utf-8"))

        do_GET = do_POST = reply

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_port, calls
        finally:
            server.shutdown()
            thread.join()


def vision_model(*instances):
    return {"models": [{"key": "vision", "type": "llm", "capabilities": {"vision": True},
                        "loaded_instances": [{"id": name} for name in instances]}]}


def completion(text):
    return {"choices": [{"message": {"content": text}}]}


def assert_jpeg(data_url, size):
    prefix, data = data_url.split(",", 1)
    assert prefix == "data:image/jpeg;base64"
    with Image.open(BytesIO(base64.b64decode(data))) as image:
        assert image.format == "JPEG"
        assert image.size == size


load_extra_path_config(str(app / "arcshift-model-paths.yaml"))
pack = app / "comfy_nodes/arcshift_video_enhance"
assert pack.parent in map(Path, folder_paths.get_folder_paths("custom_nodes"))
assert asyncio.run(nodes.load_custom_node(str(pack)))
enhance = nodes.NODE_CLASS_MAPPINGS["ArcshiftVideoEnhance"]().enhance
frame = torch.zeros(1, 32, 64, 3)

text_model = {"models": [{"key": "text-only", "type": "llm"}]}
with mock_lm({
    "/api/v1/models": [text_model, text_model, text_model],
    "/api/v1/chat": [{"output": [{"type": "message", "content": "The camera pans."}]}],
}) as (port, calls):
    result = enhance("text-only", "Pan.", "Write a video prompt.", port=port, unload_comfy_models=False)
    assert result == ("The camera pans.",)
    assert calls[1][1]["input"] == [{"type": "text", "content": "Pan."}]
    for field in ("image", "reference_image"):
        try:
            enhance("text-only", "Pan.", "Write a video prompt.", port=port, unload_comfy_models=False, **{field: frame})
        except ValueError as error:
            assert "vision model" in str(error)
        else:
            raise AssertionError(f"Accepted a text-only model with {field}")

with mock_lm({
    "/api/v1/models": [vision_model()],
    "/api/v1/models/load": [{"instance_id": "loaded-by-enhance"}],
    "/v1/chat/completions": [completion("Arms raised."), completion("<think>Drafting.</think>A dancer raises both arms.")],
    "/api/v1/models/unload": [{}],
}) as (port, calls), patch.object(model_management, "unload_all_models") as unload, patch.object(model_management, "soft_empty_cache") as clear_cache:
    result = enhance("vision", "A dancer matches the pose.", "Write a video prompt.", reference_image=frame,
                     port=port, seed=23, temperature=0.4, max_tokens=412, draft_model="draft", reasoning_tag="think")
    assert result == ("A dancer raises both arms.",)
    unload.assert_called_once_with()
    clear_cache.assert_called_once_with(True)
    assert [path for path, _ in calls] == ["/api/v1/models", "/api/v1/models/load", "/v1/chat/completions",
                                           "/v1/chat/completions", "/api/v1/models/unload"]
    assert calls[1][1] == {"model": "vision"}
    observations, draft = calls[2][1], calls[3][1]
    assert observations["max_tokens"] == 256
    assert_jpeg(observations["messages"][1]["content"][0]["image_url"]["url"], (64, 32))
    assert draft["model"] == "loaded-by-enhance"
    assert draft["seed"] == 23 and draft["draft_model"] == "draft"
    assert draft["temperature"] == 0.4 and draft["max_tokens"] == 412
    assert "Arms raised." in draft["messages"][1]["content"][0]["text"]
    assert calls[4][1] == {"instance_id": "loaded-by-enhance"}

with mock_lm({
    "/api/v1/models": [vision_model("already-loaded")],
    "/api/v1/chat": [{"model_instance_id": "already-loaded", "stats": {"model_load_time_seconds": 0},
                      "output": [{"type": "message", "content": "The camera tilts up."}]}],
}) as (port, calls):
    result = enhance("vision", "", "Write a video prompt.", image=frame, port=port, unload_comfy_models=False)
    assert result == ("The camera tilts up.",)
    assert [path for path, _ in calls] == ["/api/v1/models", "/api/v1/chat"]
    assert_jpeg(calls[1][1]["input"][0]["data_url"], (64, 32))

reasoning_vision = vision_model("already-loaded")
reasoning_vision["models"][0]["capabilities"]["reasoning"] = {"allowed_options": ["off", "on"]}
with mock_lm({
    "/api/v1/models": [reasoning_vision],
    "/api/v1/chat": [{"model_instance_id": "already-loaded", "output": [
        {"type": "message", "content": "A portrait in a navy jacket, seated near a window."},
    ]}],
}) as (port, calls):
    direction = "Written direction:\nMake the jacket navy."
    system = "Write one Krea 2 still-image prompt. Describe only enabled details of the source photo."
    result = enhance("vision", direction, system, image=frame, port=port, unload_comfy_models=False)
    assert result == ("A portrait in a navy jacket, seated near a window.",)
    payload = calls[1][1]
    assert payload["system_prompt"] == system
    assert payload["reasoning"] == "off"
    assert [item["type"] for item in payload["input"]] == ["image", "text"]
    assert payload["input"][1]["content"] == direction
    assert_jpeg(payload["input"][0]["data_url"], (64, 32))

print("Native Enhance passed: ComfyUI loaded Arcshift's node, video and still-image inputs worked, and only its own model was unloaded.")
