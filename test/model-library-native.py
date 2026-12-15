"""Run with portable Python, passing the ComfyUI source directory as the argument."""
import asyncio
import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, sys.argv[1])
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.argv = ["model-library", "--cpu"]

with tempfile.TemporaryDirectory() as temp:
    from comfy.cli_args import args
    args.cpu = True
    args.base_directory = temp
    import execution
    import folder_paths
    import torch
    from aiohttp import web
    from server import PromptServer
    from safetensors.torch import save_file
    routes = web.RouteTableDef()
    with patch.object(PromptServer, "instance", SimpleNamespace(routes=routes), create=True):
        from comfy_nodes.arcshift_workflows import model_library as library

    root = Path(folder_paths.models_dir)
    assert root.parent == Path(temp)
    mixed = root / "diffusion_models" / "KLEIN 9b"
    mixed.mkdir(parents=True)

    def write(path, *keys):
        save_file({key + ".weight": torch.zeros((1, 12288 if key == "txt_in" else 1)) for key in keys}, path)

    write(root / "Custom.safetensors", "double_stream_modulation_img.lin", "img_in", "txt_in")
    write(root / "Cinema.safetensors", "video_patch_proj", "condition_proj", "audio_patch_proj")
    write(mixed / "Photo.safetensors", "model.diffusion_model.txtfusion.projector")
    write(root / "Studio.safetensors", "video_patch_proj", "condition_proj")
    (root / "text_encoders").mkdir(exist_ok=True)
    (root / "vae").mkdir(exist_ok=True)
    save_file({"pre_block.attn.zero_k_bias": torch.zeros(1)}, root / "vae" / "Custom.safetensors")
    write(root / "text_encoders" / "Custom.safetensors", "visual.deepstack_merger_list.0.norm", "model.layers.49.self_attn.q_proj")
    write(root / "Portrait.safetensors", "txt_in.text_norm", "modulation.1", "transformer_blocks.0.attn.norm_q",
          "img_in", "proj_out", "transformer_blocks.0.img_mlp.gate_up")
    (root / "partial.safetensors").write_bytes(b"unfinished")
    endpoint = next(route.handler for route in routes if route.path == "/arcshift/models")
    families = json.loads(asyncio.run(endpoint(None)).text)["families"]
    assert families == {
        "text_encoders/custom.safetensors": "h3-image-text-encoder",
        "vae/custom.safetensors": "h3-video-audio-vae",
        "@root/custom.safetensors": "klein", "@root/cinema.safetensors": "h3-video",
        "klein 9b/photo.safetensors": "krea2", "@root/studio.safetensors": "h3-image",
        "@root/portrait.safetensors": "qwen-image-2.1",
    }, families
    with patch.object(library.comfy.sd, "load_diffusion_model") as load:
        library.ArcshiftRootUNETLoader().load("Custom.safetensors", "default")
        load.assert_called_once_with(str(root / "Custom.safetensors"))
    with patch.object(library.comfy.sd, "load_clip") as load:
        for kind in ("krea2", "flux2", "minimax", "qwen_image"):
            library.ArcshiftRootCLIPLoader().load("Custom.safetensors", kind, "default")
            assert load.call_args.kwargs["clip_type"].name == kind.upper()
    with patch.object(library.comfy.sd, "VAE") as vae:
        library.ArcshiftRootVAELoader().load("Custom.safetensors")
        vae.return_value.throw_exception_if_invalid.assert_called_once()
    try:
        library._root_file("../Custom.safetensors")
    except ValueError:
        pass
    else:
        raise AssertionError("Paths outside the root must be rejected")
    print("Model discovery and root loader checks passed")
