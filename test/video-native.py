"""Run with portable Python and a JSON file produced by saveVideoInputs()."""
import asyncio
import json
import sys
import tempfile
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

inputs = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
runtime = tempfile.TemporaryDirectory(prefix="studio-native-runtime-")
sys.argv = ["video-native", "--cpu", "--base-directory", runtime.name]
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "ComfyUI"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import av
import torch
from PIL import Image
from comfy.cli_args import args
args.cpu = True
args.base_directory = runtime.name
import execution
import folder_paths
import nodes
from comfy_api.latest import io, InputImpl, Types
from comfy_extras.nodes_video import SaveVideo
from comfy_extras.nodes_minimax_h3 import MiniMaxH3ImageToVideo
from comfy_nodes.arcshift_output import NODE_CLASS_MAPPINGS as ARCSHIFT_OUTPUT_NODES
from comfy_nodes.arcshift_workflows import NODE_CLASS_MAPPINGS as ARCSHIFT_WORKFLOW_NODES
from comfy_nodes.arcshift_workflows.image_approval import ArcshiftImageApproval, ArcshiftPreviewImage, _save_video_preview


class NativeClip:
    def tokenize(self, prompt, images):
        self.images = images
        return {"prompt": prompt}

    def encode_from_tokens_scheduled(self, tokens):
        return [[torch.zeros(1, 1, 2), {}]]


class NativeVae:
    def encode(self, image):
        return torch.zeros(1, 24, 1, image.shape[1] // 16, image.shape[2] // 16)


for first_frame in [None, torch.zeros(1, 32, 64, 3)]:
    clip = NativeClip()
    result = MiniMaxH3ImageToVideo.execute(clip, NativeVae(), "A paper boat.", 64, 64, 22, first_frame=first_frame)
    conditioning, latent = result.result
    assert len(clip.images) == (0 if first_frame is None else 1)
    assert latent["samples"].is_nested
    assert len(latent["samples"].unbind()) == 2
    assert ("minimax_keyframes" in conditioning[0][1]) == (first_frame is not None)


class NativeVideo(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id="NativeVideo", outputs=[io.Video.Output()])

    @classmethod
    def execute(cls):
        images = torch.linspace(0, 1, 6 * 32 * 48 * 3).reshape(6, 32, 48, 3)
        audio = {"waveform": torch.zeros(1, 2, 12000), "sample_rate": 48000}
        return io.NodeOutput(InputImpl.VideoFromComponents(Types.VideoComponents(images=images, frame_rate=Fraction(24), audio=audio)))


async def check(directory):
    folder_paths.set_output_directory(directory)
    nodes.NODE_CLASS_MAPPINGS.update({"NativeVideo": NativeVideo, "SaveVideo": SaveVideo, **ARCSHIFT_OUTPUT_NODES})
    inputs.update(video=["source", 0], filename_prefix="native-save-check")
    server = SimpleNamespace(client_id=None, send_sync=lambda *args, **kwargs: None)
    for save_class in ("ArcshiftSaveVideoWithoutMetadata", "FramefieldSaveVideoWithoutMetadata", "SaveVideo"):
        graph = {"source": {"class_type": "NativeVideo", "inputs": {}}, "save": {"class_type": save_class, "inputs": inputs}}
        valid, _, outputs, errors = await execution.validate_prompt("native-video", graph, None)
        assert valid, errors
        executor = execution.PromptExecutor(server, cache_type=execution.CacheType.NONE, cache_args={"ram": 0, "ram_inactive": 0})
        await executor.execute_async(graph, "native-video", extra_data={"extra_pnginfo": {"workflow": {"name": "fixture"}}}, execute_outputs=outputs)
        assert executor.success, executor.status_messages
        filename = executor.history_result["outputs"]["save"]["images"][0]["filename"]
        with av.open(str(Path(directory) / filename)) as container:
            video = container.streams.video[0]
            assert video.codec_context.name == "h264"
            assert (video.width, video.height) == (48, 32)
            assert video.average_rate == 24
            assert len(container.streams.audio) == 1
            assert sum(1 for _ in container.decode(video=0)) == 6
            for key in ("prompt", "workflow"):
                assert (key in container.metadata) == (save_class == "SaveVideo"), container.metadata

    tag = {"workflow": {"name": "fixture"}, "comment": "private source tag"}
    tagged_path = str(Path(directory) / "tagged.mp4")
    NativeVideo.execute().result[0].save_to(
        tagged_path, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264, metadata=tag,
    )
    with av.open(tagged_path) as source:
        assert tag.keys() <= source.metadata.keys(), source.metadata
    _save_video_preview(InputImpl.VideoFromFile(tagged_path), directory, "review.mp4")
    with av.open(str(Path(directory) / "review.mp4")) as review:
        assert tag.keys().isdisjoint(review.metadata), review.metadata
        assert review.streams.video[0].average_rate == 24
        assert len(review.streams.audio) == 1
        assert sum(1 for _ in review.decode(video=0)) == 6

    folder_paths.set_temp_directory(directory)
    assert ArcshiftImageApproval.INPUT_TYPES()["hidden"] == {"unique_id": "UNIQUE_ID"}
    for legacy_name in ("FramefieldImageApproval", "LMStudioImageApproval"):
        legacy = ARCSHIFT_WORKFLOW_NODES[legacy_name]
        assert issubclass(legacy, ArcshiftImageApproval) and legacy.DEPRECATED
    assert "hidden" not in ArcshiftPreviewImage.INPUT_TYPES()
    preview = ArcshiftPreviewImage().save_images(torch.zeros(1, 32, 48, 3))["ui"]["images"][0]
    assert preview["type"] == "temp"
    with Image.open(Path(directory) / preview["filename"]) as image:
        assert image.info == {}, image.info

    for channels, mode in ((1, "L"), (3, "RGB"), (4, "RGBA")):
        images = torch.full((2, 32, 48, channels), 0.25)
        saver = ARCSHIFT_OUTPUT_NODES["ArcshiftSaveImageWithoutMetadata"]()
        saved = saver.save_images(images, f"native-image-{mode}")
        assert saved["result"][0] is images
        assert len(saved["ui"]["images"]) == 2
        for item in saved["ui"]["images"]:
            with Image.open(Path(directory) / item["filename"]) as image:
                assert (image.size, image.mode) == ((48, 32), mode)
                assert image.info == {}, image.info


with tempfile.TemporaryDirectory(prefix="studio-native-video-") as directory:
    asyncio.run(check(directory))
runtime.cleanup()
print("Native ComfyUI execution passed: H3 conditioning, H.264 video with audio, and optional output metadata.")
