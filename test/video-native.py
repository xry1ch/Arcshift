"""Run with portable Python and a JSON file produced by saveVideoInputs()."""
import asyncio
import json
import sys
import tempfile
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

inputs = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
comfy = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parents[3] / "ComfyUI"
runtime = tempfile.TemporaryDirectory(prefix="studio-native-runtime-")
sys.argv = ["video-native", "--cpu", "--base-directory", runtime.name]
sys.path.insert(0, str(comfy))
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
from comfy.sampler_helpers import prepare_mask
from comfy.patcher_extension import WrappersMP
from comfy_api.latest import io, InputImpl, Types
from comfy_extras.nodes_video import SaveVideo
from comfy_extras.nodes_minimax_h3 import MiniMaxH3ImageToVideo, MiniMaxH3ReferenceToVideo
from comfy_nodes.arcshift_output import NODE_CLASS_MAPPINGS as ARCSHIFT_OUTPUT_NODES
from comfy_nodes.arcshift_workflows import NODE_CLASS_MAPPINGS as ARCSHIFT_WORKFLOW_NODES
from comfy_nodes.arcshift_workflows import h3_continuation, soundtrack
from comfy_nodes.arcshift_workflows.image_approval import ArcshiftImageApproval, ArcshiftPreviewImage, _save_video_preview


class NativeClip:
    def tokenize(self, prompt, images=None, minimax_ref_items=None):
        self.images = images
        self.refs = minimax_ref_items
        return {"prompt": prompt}

    def encode_from_tokens_scheduled(self, tokens):
        return [[torch.zeros(1, 1, 2), {}]]


class NativeVae:
    def encode(self, image):
        return torch.zeros(1, 24, 1, image.shape[1] // 16, image.shape[2] // 16)


unload = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3UnloadTextEncoder"]().unload
encoder = SimpleNamespace(patcher=SimpleNamespace(load_device=torch.device("cuda:0")))
conditioning = NativeClip().encode_from_tokens_scheduled([])
with patch.object(h3_continuation.model_management, "unload_model_and_clones") as release, \
        patch.object(h3_continuation.model_management, "get_free_memory", return_value=0):
    assert unload(encoder, conditioning)[0] is conditioning
    encoder.patcher.load_device = torch.device("cpu")
    assert unload(encoder, conditioning)[0] is conditioning
    release.assert_called_once_with(encoder.patcher, unload_additional_models=False)

unload_model = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3UnloadModel"]().unload
model = SimpleNamespace(load_device=torch.device("cuda:0"))
sampled, original = {"samples": torch.ones(1)}, {"samples": torch.zeros(1)}
with patch.object(h3_continuation.model_management, "unload_model_and_clones") as release, \
        patch.object(h3_continuation.model_management, "get_free_memory", return_value=0):
    video, audio = unload_model(model, sampled)
    assert video is sampled and audio is sampled
    release.assert_called_once_with(model, unload_additional_models=False)
    model.load_device = torch.device("cpu")
    video, audio = unload_model(model, sampled, original)
    assert video is sampled and audio is original
    assert release.call_count == 1


apply_headroom = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3SamplingHeadroom"]().apply
prepare_encoder = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3EncoderHeadroom"]().apply
gib = 1024**3
control = Mock()
model = Mock(load_device=torch.device("cuda:0"))
with patch.object(h3_continuation, "os", SimpleNamespace(name="nt")), \
        patch.object(torch.version, "cuda", "test"), \
        patch.dict(sys.modules, {"comfy_aimdo": SimpleNamespace(control=control)}), \
        patch.object(h3_continuation.model_management, "get_total_memory") as capacity:
    model.is_dynamic.return_value = False
    assert apply_headroom(model)[0] is model
    encoder = SimpleNamespace(patcher=model, encode_from_tokens_scheduled=Mock(return_value=conditioning))
    video_vae, audio_vae = Mock(), Mock()
    assert prepare_encoder(encoder, video_vae, audio_vae)[0] is encoder
    model.is_dynamic.return_value = True
    capacity.return_value = 24 * gib
    control.get_simple_vram_headroom.return_value = gib
    with patch.object(h3_continuation, "_unload_weights") as release:
        guarded, = prepare_encoder(encoder, video_vae, audio_vae)
        assert guarded is not encoder and guarded.patcher is encoder.patcher
        release.assert_not_called()
        assert guarded.encode_from_tokens_scheduled(["prompt"], show_pbar=False) is conditioning
        assert release.call_args_list == [call(video_vae.patcher, "Reference video VAE"), call(audio_vae.patcher, "Reference audio VAE")]
        encoder.encode_from_tokens_scheduled.assert_called_once_with(["prompt"], show_pbar=False)
        assert control.set_simple_vram_headroom.call_args_list == [call(5 * gib), call(gib)]
        control.set_simple_vram_headroom.reset_mock()
        encoder.encode_from_tokens_scheduled.side_effect = asyncio.CancelledError
        try:
            guarded.encode_from_tokens_scheduled([])
            raise AssertionError("Expected Qwen cancellation")
        except asyncio.CancelledError:
            assert control.set_simple_vram_headroom.call_args_list == [call(5 * gib), call(gib)]
    for total, reserve in [(24, 5), (12, 3)]:
        capacity.return_value = total * gib
        patched, = apply_headroom(model)
        assert patched is model.clone.return_value
        wrapper, sample = patched.add_wrapper.call_args.args
        assert wrapper == WrappersMP.OUTER_SAMPLE
        control.get_simple_vram_headroom.return_value = gib
        for error in [None, RuntimeError("sampling failed"), asyncio.CancelledError()]:
            control.set_simple_vram_headroom.reset_mock()
            executor = Mock(return_value=sampled, side_effect=error)
            try:
                assert sample(executor, original, seed=42) is sampled
                assert error is None
            except (RuntimeError, asyncio.CancelledError) as caught:
                assert caught is error
            executor.assert_called_once_with(original, seed=42)
            assert control.set_simple_vram_headroom.call_args_list == [call(reserve * gib), call(gib)]
        control.get_simple_vram_headroom.return_value = 6 * gib
        control.set_simple_vram_headroom.reset_mock()
        assert sample(lambda: sampled) is sampled
        control.set_simple_vram_headroom.assert_not_called()


for first_frame in [None, torch.zeros(1, 32, 64, 3)]:
    clip = NativeClip()
    result = MiniMaxH3ImageToVideo.execute(clip, NativeVae(), "A paper boat.", 64, 64, 22, first_frame=first_frame)
    conditioning, latent = result.result
    assert len(clip.images) == (0 if first_frame is None else 1)
    assert latent["samples"].is_nested
    assert len(latent["samples"].unbind()) == 2
    assert ("minimax_keyframes" in conditioning[0][1]) == (first_frame is not None)


clip = NativeClip()
picture = torch.zeros(1, 64, 64, 3)
cond, target = MiniMaxH3ImageToVideo.execute(clip, NativeVae(), "A cut.", 64, 64, 141,
                                            first_frame=picture, last_frame=picture).result
assert [item["resolved_frame_index"] for item in cond[0][1]["minimax_keyframes"]] == [0, 140]
cond, previous = MiniMaxH3ReferenceToVideo.execute(clip, "<Picture 1>", 64, 64, 124, vae=NativeVae(),
                                                  ref_images={"ref_image_0": picture}).result
assert clip.refs[0]["type"] == "image"
previous["samples"].unbind()[0].fill_(3)
for transition, protected in [("lock", 12), ("blend", 8)]:
    node = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3MaskedContext"]()
    guided, timing, masked = node.prepare(cond, target, 39, previous, transition=transition)
    assert timing["trim_frames"] == 39 and timing["timeline_end"] == 226
    assert "audio_latent" in guided[0][1]["minimax_keyframes"][0]
    assert "minimax_refs" in guided[0][1]
    video, audio = masked["samples"].unbind()
    assert (video[:, :, :12] == 3).all() and (video[:, :, 12:] == 0).all()
    assert not target["samples"].unbind()[0].any()
    v_mask, a_mask = masked["noise_mask"].unbind()
    assert prepare_mask(v_mask, video.shape, "cpu").shape == video.shape
    assert prepare_mask(a_mask, audio.shape, "cpu").shape == audio.shape
    assert (v_mask[:, :, :protected] == 0).all() and (v_mask[:, :, protected:] == 1).all()
    assert (a_mask == 1).all()
    trimmed, sound = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3TrimContinuation"]().trim(
        torch.zeros(141, 64, 64, 3), timing, {"waveform": torch.zeros(1, 2, 188000), "sample_rate": 32000})
    assert len(trimmed) == 102 and sound["waveform"].shape[-1] == 136000

_, five = MiniMaxH3ImageToVideo.execute(clip, NativeVae(), "A cut.", 64, 64, 158).result
_, five_timing, five_masked = node.prepare(cond, five, 39, previous, transition="blend")
assert five_timing["timeline_end"] == 243
assert (five_masked["noise_mask"].unbind()[0][:, :, :8] == 0).all()
frames, track = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3TrimContinuation"]().trim(
    torch.zeros(158, 64, 64, 3), five_timing, {"waveform": torch.zeros(1, 2, 263 * 800), "sample_rate": 32000})
assert len(frames) == 119 and track["waveform"].shape[-1] == 158667


class NativeVideo(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id="NativeVideo", outputs=[io.Video.Output()])

    @classmethod
    def execute(cls):
        images = torch.linspace(0, 1, 6 * 32 * 48 * 3).reshape(6, 32, 48, 3)
        audio = {"waveform": torch.zeros(1, 2, 12000), "sample_rate": 48000}
        return io.NodeOutput(InputImpl.VideoFromComponents(Types.VideoComponents(images=images, frame_rate=Fraction(24), audio=audio)))


class ReferenceFixture:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}

    RETURN_TYPES = ("CLIP", "IMAGE", "AUDIO")
    FUNCTION = "create"

    def create(self):
        return NativeClip(), torch.zeros(5, 64, 64, 3), {"waveform": torch.zeros(1, 2, 32000), "sample_rate": 32000}


class CheckReferences:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip": ("CLIP",), "positive": ("CONDITIONING",)}}

    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "check"

    def check(self, clip, positive):
        assert [ref["type"] for ref in clip.refs] == ["image", "video", "audio", "video", "audio"]
        return ()


def link_directory(link, target):
    if sys.platform == "win32":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


async def check_edit_review(directory, source):
    output = directory / "physical"
    configured = directory / "linked"
    relative = Path("h3_chains/arcshift_0123456789abcdef/exports/videos/original/generation/ArcshiftEdit_001.mp4")
    movie = output / relative
    movie.parent.mkdir(parents=True)
    movie.write_bytes(source.read_bytes())
    link_directory(configured, output)
    run = output / "h3_chains" / relative.parts[1]
    outside = directory / "other"
    outside.mkdir()
    link_directory(run / "redirect", outside)
    bridge = ARCSHIFT_WORKFLOW_NODES["ArcshiftEditVideo"]()
    review = ARCSHIFT_WORKFLOW_NODES["ArcshiftVideoApproval"]()
    with patch.object(folder_paths, "get_output_directory", return_value=str(configured)), \
            patch.object(folder_paths, "get_temp_directory", return_value=str(configured)):
        for path in (movie, configured / relative):
            video, = bridge.open_video(str(path))
            with patch.object(review, "review_images") as approve:
                await review.review_video(video)
                name = approve.call_args.kwargs["preview_images"][0]["filename"]
            with av.open(str(output / name)) as clip:
                assert len(clip.streams.audio) == 1
                assert sum(1 for _ in clip.decode(video=0)) == 6
        for path in (directory / relative, run / ".." / movie.name, run / "redirect" / movie.name, run / "other.mp4"):
            try:
                bridge.open_video(str(path))
            except ValueError:
                continue
            raise AssertionError(f"Unexpectedly accepted {path}")


async def check_descriptions():
    from comfy_extras.nodes_textgen import TextGenerate

    generate = Mock(return_value=[1, 2])
    model = SimpleNamespace(tokenize=lambda *args, **kwargs: [[]], generate=generate, decode=lambda ids: "blue jacket")

    class VisualEncoder:
        INPUT_TYPES = staticmethod(lambda: {"required": {}})
        RETURN_TYPES = ("CLIP",)
        FUNCTION = "load"
        loads = 0

        def load(self):
            VisualEncoder.loads += 1
            return (model,)

    class Frames:
        INPUT_TYPES = staticmethod(lambda: {"required": {}})
        RETURN_TYPES = ("IMAGE",)
        FUNCTION = "read"
        value = 0

        def read(self):
            return (torch.full((2, 8, 8, 3), self.value, dtype=torch.float32),)

    class Captions:
        INPUT_TYPES = staticmethod(lambda: {"required": {"text": ("STRING", {"forceInput": True})}})
        RETURN_TYPES = ()
        FUNCTION = "check"
        OUTPUT_NODE = True

        def check(self, text):
            assert text == "blue jacket"
            return ()

    server = SimpleNamespace(client_id=None, send_sync=lambda *args, **kwargs: None)
    graph = {"loader": {"class_type": "VisualEncoder", "inputs": {}}, "frames": {"class_type": "Frames", "inputs": {}},
             "describe": {"class_type": "ArcshiftEditDescribe", "inputs": {
                 "clip": ["loader", 0], "image": ["frames", 0], "model_name": "Qwen", "prompt": "Describe", "max_length": 500}},
             "out": {"class_type": "Captions", "inputs": {"text": ["describe", 0]}}}
    with patch.dict(nodes.NODE_CLASS_MAPPINGS, VisualEncoder=VisualEncoder, Frames=Frames, Captions=Captions,
                    TextGenerate=TextGenerate, **ARCSHIFT_WORKFLOW_NODES):
        for value, changes, calls in [(0, {}, 1), (0, {}, 1), (1, {}, 2), (1, {"prompt": "New shot"}, 3),
                                      (1, {"model_name": "Other"}, 4), (1, {"max_length": 120}, 5)]:
            Frames.value = value
            graph["describe"]["inputs"].update(changes)
            valid, _, outputs, errors = await execution.validate_prompt("captions", graph, None)
            assert valid, errors
            executor = execution.PromptExecutor(server, cache_type=execution.CacheType.NONE, cache_args={"ram": 0, "ram_inactive": 0})
            result = await executor.execute_async(graph, "captions", execute_outputs=outputs) or executor
            assert result.success, result.status_messages
            assert generate.call_count == VisualEncoder.loads == calls


async def check_tracking():
    from comfy_extras.nodes_sam3 import SAM3_VideoTrack
    from scipy.ndimage import binary_dilation, binary_fill_holes

    frames = torch.zeros(6, 32, 48)
    frames[1] = 1
    frames[2, :20, 2:30] = 1
    frames[2, 4:9, 8:16] = 0
    frames[3, 10, 10] = 1
    frames[4, 8:18, 30:40] = 0.6
    frames[5, 0, 0] = 1
    grow = ARCSHIFT_WORKFLOW_NODES["ArcshiftEditMask"]().expand_mask
    for radius in (0, 1, 4, 40, 120):
        for flip in (False, True):
            expanded, = grow(frames, radius, flip)
            for frame, actual in zip(frames, expanded):
                source = (1 - frame if flip else frame).numpy() > 0
                expected = binary_fill_holes(binary_dilation(source, iterations=radius) if radius else source)
                assert torch.equal(actual, torch.from_numpy(expected))

    packed = torch.arange(6 * 2 * 4, dtype=torch.uint8).reshape(6, 2, 4, 1)
    forward = Mock(return_value={"packed_masks": packed, "n_frames": 6, "scores": [0.8, 0.9]})
    model = SimpleNamespace(get_dtype=lambda: torch.float32, diffusion_model=SimpleNamespace(forward_video=forward))

    class TrackingFixture:
        INPUT_TYPES = staticmethod(lambda: {"required": {}})
        RETURN_TYPES = ("MODEL", "IMAGE", "MASK")
        FUNCTION = "load"
        loads = 0

        def load(self):
            TrackingFixture.loads += 1
            return SimpleNamespace(model=model), torch.zeros(6, 4, 8, 3), torch.ones(1, 4, 8)

    server = SimpleNamespace(client_id=None, send_sync=lambda *args, **kwargs: None)
    tracker = ARCSHIFT_WORKFLOW_NODES["ArcshiftEditTracker"]
    graph = {"fixture": {"class_type": "TrackingFixture", "inputs": {}},
             "track": {"class_type": "ArcshiftEditTracker", "inputs": {
                 "model": ["fixture", 0], "images": ["fixture", 1], "initial_mask": ["fixture", 2],
                 "detect_interval": 4, "detection_threshold": 0.35, "max_objects": 0, "cache_key": "one"}},
             "tracks": {"class_type": "ArcshiftEditTracks", "inputs": {"tracks": ["track", 0]}}}

    async def run():
        valid, _, outputs, errors = await execution.validate_prompt("tracking", graph, None)
        assert valid, errors
        executor = execution.PromptExecutor(server, cache_type=execution.CacheType.NONE, cache_args={"ram": 0, "ram_inactive": 0})
        result = await executor.execute_async(graph, "tracking", execute_outputs=outputs) or executor
        assert result.success, result.status_messages
        return result.history_result["outputs"].get("tracks")

    with patch.dict(nodes.NODE_CLASS_MAPPINGS, TrackingFixture=TrackingFixture, SAM3_VideoTrack=SAM3_VideoTrack,
                    **ARCSHIFT_WORKFLOW_NODES), patch("comfy.model_management.load_model_gpu"), \
            patch.object(tracker, "_limit", packed.nbytes):
        preview = await run()
        assert preview["cached"] == [True] and preview["frames"] == [6] and preview["count"] == [2]
        assert preview["mask_layout"] == [{"width": 8, "height": 4, "batch": 24}]
        from comfy_nodes.arcshift_workflows.video_edit import _preview_masks
        signature = preview["signature"][0]
        response = await _preview_masks(SimpleNamespace(match_info={"signature": signature, "start": "2"}))
        assert response.body == packed[2:].numpy().tobytes()
        assert forward.call_args.kwargs["detect_interval"] == 4
        for start in (0, 2):
            graph["tracks"]["inputs"].update(start=start, length=4)
            await run()
        assert TrackingFixture.loads == forward.call_count == 1
        select = ARCSHIFT_WORKFLOW_NODES["ArcshiftEditTracks"]().select
        clip, labels = select(tracker._cache["one"], "[0,1]", preview["signature"][0], 2, 4)
        assert torch.equal(clip["packed_masks"], packed[2:]) and clip["n_frames"] == 4
        assert json.loads(labels) == [{"track": 1, "role": 1, "start": 0, "end": 4}]
        graph["track"]["inputs"]["reuse_signature"] = signature
        for objects in ("[0]", "[1]", "[0,1]"):
            graph["tracks"]["inputs"].update(objects=objects, signature=signature)
            await run()
            sliced, _ = select(tracker._cache["one"], signature=signature, objects=objects, start=2, length=4)
            assert torch.equal(sliced["packed_masks"], packed[2:, json.loads(objects)])
        assert TrackingFixture.loads == forward.call_count == 1
        assert torch.equal(tracker._cache["one"]["packed_masks"], packed)
        for ids, key in [("[]", signature), ("[2]", signature), ("[true]", signature), ("[0]", "wrong")]:
            try:
                select(tracker._cache["one"], signature=key, objects=ids, length=4)
            except ValueError:
                continue
            raise AssertionError("Accepted invalid object selection")
        del graph["track"]["inputs"]["reuse_signature"]
        graph["track"]["inputs"]["cache_key"] = "two"
        await run()
        assert TrackingFixture.loads == forward.call_count == 2 and list(tracker._cache) == ["two"]
        try:
            tracker().track("one", reuse_signature=signature)
            raise AssertionError("Expected an expired selection")
        except ValueError as exc:
            assert "expired" in str(exc)
        assert forward.call_count == 2
        tracker._cache.clear()


def check_object_detail(directory):
    from comfy.nested_tensor import NestedTensor
    from comfy_execution.graph import DynamicPrompt

    begin = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3EditMasks"]().begin
    record = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3EditSegment"]().record
    composite = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3EditComposite"]().composite
    masks, = begin(DynamicPrompt({}), "masks")
    # One 32 px cell on each side. The second segment overlaps the first by one frame.
    for index, trim, start, col in [(1, 0, 0, 0), (2, 1, 4, 3)]:
        noise = torch.zeros(1, 1, 2, 2, 4)
        noise[..., 0, col] = 1
        latent = {"noise_mask": NestedTensor((noise, torch.zeros(1, 1, 2, 5)))}
        segment = {"index": index, "raw_frames": 5, "delivered_frames": 5 - trim}
        assert record(masks, segment, latent, trim, start) == (segment,)

    frames = torch.zeros(9, 32, 64, 3)
    frames[..., 1] = 1
    audio = {"waveform": torch.zeros(1, 2, 18000), "sample_rate": 48000}
    video = InputImpl.VideoFromComponents(Types.VideoComponents(images=frames, frame_rate=Fraction(24), audio=audio))
    path = str(directory / "object-edit.mp4")
    video.save_to(path, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)
    source = torch.zeros(9, 64, 128, 3)
    source[..., 0] = 1
    result, = composite(InputImpl.VideoFromFile(path), source, masks)
    _save_video_preview(result, str(directory), "object-review.mp4")
    with av.open(str(directory / "object-review.mp4")) as review:
        assert review.streams.video[0].average_rate == 24 and len(review.streams.audio) == 1
        images = [frame.to_ndarray(format="rgb24") for frame in review.decode(video=0)]
        assert len(images) == 9
        for i, image in enumerate(images):
            assert image.shape == (64, 128, 3)
            edited, original = (8, 120) if i < 5 else (120, 8)
            assert image[32, edited, 1] > 240 and image[32, original, 0] > 240


async def check(directory):
    folder_paths.set_output_directory(directory)
    await check_descriptions()
    await check_tracking()
    class VideoDecoder:
        def decode(self, z):
            length = (z.shape[2] - 2) // 5 * 17 + 5
            return torch.full((length, 64, 64, 3), 0.75 if length == 124 else 0.25)

    class AudioDecoder:
        audio_sample_rate = 32000

        def decode(self, z):
            return torch.zeros(1, z.shape[-1] * 800, 2)

    with patch.object(h3_continuation, "_state_root", return_value=Path(directory)):
        save = h3_continuation.ArcshiftH3SaveAVState()
        a = save.save(previous, "clip")["result"][0]
        b = save.save(masked, "clip", timing)["result"][0]
        loaded, = h3_continuation.ArcshiftH3LoadAVState().load(b)
        resized, = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3TakeTiming"]().timing(loaded, 39, 128, 96)
        assert resized["timeline_start"] == 124 and resized["timeline_end"] == 226
        trimmed, _ = h3_continuation.ArcshiftH3TrimContinuation().trim(torch.zeros(141, 96, 128, 3), resized)
        assert trimmed.shape == (102, 96, 128, 3)
        retime = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3RifeTiming"]().retime
        for fps, factor in [(48, 2), (60, 5)]:
            source = torch.arange(101 * factor + 1)
            output, = retime(source, resized, fps)
            assert len(output) == 102 * fps // 24 and output[-1] == source[-1]
            assert output[1] == (1 if fps == 48 else 2)
        voice = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3DialoguePreview"]().preview(
            {"waveform": torch.zeros(1, 2, 32000), "sample_rate": 32000})["ui"]["audio"][0]
        assert voice["filename"].endswith(".flac") and voice["type"] == "temp"
        clips = [{"checkpoint": a, "trim": 0, "blend": False}, {"checkpoint": b, "trim": 39, "blend": True}]
        rendered = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3RenderSequence"]().render(
            VideoDecoder(), AudioDecoder(), json.dumps(clips), "cut", False)
        path = str(Path(directory) / rendered["ui"]["images"][0]["filename"])
        with av.open(path) as output:
            assert output.streams.video[0].average_rate == 24
            assert len(output.streams.audio) == 1
            brightness = [frame.to_ndarray(format="rgb24").mean() for frame in output.decode(video=0)]
            assert len(brightness) == 226 and brightness[110] > 170 and brightness[111] < 80
        with av.open(path) as output:
            stream = output.streams.audio[0]
            assert abs(float(stream.duration * stream.time_base) - 226 / 24) < 0.002
        # A long context after a short extension cannot replace more than that clip contributes.
        _, short = MiniMaxH3ImageToVideo.execute(clip, NativeVae(), "A cut.", 64, 64, 107).result
        _, first_timing = h3_continuation.ArcshiftH3ContinueAV().prepare(cond, short, 90, previous)
        first = save.save(short, "clip", first_timing)["result"][0]
        _, next_timing = h3_continuation.ArcshiftH3ContinueAV().prepare(cond, short, 90, h3_continuation.ArcshiftH3LoadAVState().load(first)[0])
        last = save.save(short, "clip", next_timing)["result"][0]
        cuts = [clips[0], {"checkpoint": first, "trim": 90, "blend": False}, {"checkpoint": last, "trim": 90, "blend": True}]
        rendered = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3RenderSequence"]().render(
            VideoDecoder(), AudioDecoder(), json.dumps(cuts), "short", False)
        with av.open(str(Path(directory) / rendered["ui"]["images"][0]["filename"])) as output:
            assert len(list(output.decode(video=0))) == 158
    nodes.NODE_CLASS_MAPPINGS.update({"NativeVideo": NativeVideo, "SaveVideo": SaveVideo, **ARCSHIFT_OUTPUT_NODES})
    inputs.update(video=["source", 0], filename_prefix="native-save-check")
    server = SimpleNamespace(client_id=None, send_sync=lambda *args, **kwargs: None)
    nodes.NODE_CLASS_MAPPINGS.update({"ReferenceFixture": ReferenceFixture, "CheckReferences": CheckReferences,
                                     "MiniMaxH3ReferenceToVideo": MiniMaxH3ReferenceToVideo})
    graph = {"source": {"class_type": "ReferenceFixture", "inputs": {}},
             "refs": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
                 "clip": ["source", 0], "prompt": "<Video 2>", "width": 64, "height": 64, "length": 39,
                 "ref_image_size": "match", "ref_images.ref_image_0": ["source", 1],
                 "ref_videos.ref_video_0": ["source", 1], "ref_videos.ref_video_1": ["source", 1],
                 "ref_video_audios.ref_video_audio_1": ["source", 2], "ref_audios.ref_audio_0": ["source", 2]}},
             "check": {"class_type": "CheckReferences", "inputs": {"clip": ["source", 0], "positive": ["refs", 0]}}}
    valid, _, outputs, errors = await execution.validate_prompt("native-refs", graph, None)
    assert valid, errors
    executor = execution.PromptExecutor(server, cache_type=execution.CacheType.NONE, cache_args={"ram": 0, "ram_inactive": 0})
    result = await executor.execute_async(graph, "native-refs", execute_outputs=outputs) or executor
    assert result.success, result.status_messages
    for save_class in ("ArcshiftSaveVideoWithoutMetadata", "FramefieldSaveVideoWithoutMetadata", "SaveVideo"):
        graph = {"source": {"class_type": "NativeVideo", "inputs": {}}, "save": {"class_type": save_class, "inputs": inputs}}
        valid, _, outputs, errors = await execution.validate_prompt("native-video", graph, None)
        assert valid, errors
        executor = execution.PromptExecutor(server, cache_type=execution.CacheType.NONE, cache_args={"ram": 0, "ram_inactive": 0})
        result = await executor.execute_async(graph, "native-video", extra_data={"extra_pnginfo": {"workflow": {"name": "fixture"}}}, execute_outputs=outputs) or executor
        assert result.success, result.status_messages
        filename = result.history_result["outputs"]["save"]["images"][0]["filename"]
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
    await check_edit_review(Path(directory), Path(tagged_path))
    from comfy_nodes.arcshift_workflows import video_effects
    effects = ARCSHIFT_WORKFLOW_NODES["ArcshiftVideoEffects"]().apply
    folder_paths.set_temp_directory(directory)
    check_object_detail(Path(directory))
    review = ARCSHIFT_WORKFLOW_NODES["ArcshiftVideoApproval"]()
    def packets(path):
        with av.open(str(path)) as clip:
            return [(p.stream.type, bytes(p)) for p in clip.demux() if p.size]

    original = InputImpl.VideoFromFile(tagged_path)
    streamed, = effects(original, 0, 0, 0, 0, 0, end_seconds=0.1, end_black=100, optimize_crf=20)
    for candidate in (original, streamed, NativeVideo.execute().result[0]):
        with patch.object(review, "review_images") as approve:
            await review.review_video(candidate, optimize_crf=20, source_bytes=Path(tagged_path).stat().st_size,
                                      enhanced_prompt="A boat on a pond.")
            assert approve.call_args.kwargs["enhanced_prompt"] == "A boat on a pond."
            preview_file = approve.call_args.args[0]
            details = approve.call_args.kwargs["preview_images"][0]
        preview_path = Path(directory) / details["filename"]
        assert details["optimized_bytes"] == preview_path.stat().st_size
        assert details["source_bytes"] == Path(tagged_path).stat().st_size
        if candidate is streamed:
            assert packets(streamed.get_stream_source()) == packets(preview_path)
        saved_path = str(Path(directory) / "optimized.mp4")
        preview_file.save_to(saved_path, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)
        assert packets(saved_path) == packets(preview_path)
        with av.open(saved_path) as saved:
            assert tag.keys().isdisjoint(saved.metadata)
            assert saved.streams.video[0].average_rate == 24 and len(saved.streams.audio) == 1
            assert sum(1 for _ in saved.decode(video=0)) == 6
    stamp = ARCSHIFT_WORKFLOW_NODES["ArcshiftImageWatermark"]().apply
    logo = torch.ones(1, 16, 32, 4)
    logo[..., 3] = 0.5
    blank = torch.zeros(1, 50, 100, 4)
    for i, position in enumerate(video_effects.POSITIONS):
        marked, = stamp(blank, logo, position, 20)
        y, x = [1, 20, 39][i // 3], [1, 40, 79][i % 3]
        assert torch.allclose(marked[:, y:y+10, x:x+20], torch.tensor([1., 1., 1., 0.5]))
        assert marked[..., 3].sum().isclose(torch.tensor(100.)) and not blank.any()
    marked, = effects(InputImpl.VideoFromFile(tagged_path), 0, 0, 0, 0, 0, logo, "center", 30)
    assert marked.get_frame_count() == 6 and marked.get_components().audio["sample_rate"] == 48000
    invert = json.dumps({"curves": [257 * i for i in reversed(range(256)) for _ in range(3)],
                         "matrix": torch.eye(3).tolist(), "mix": 1, "vibrance": 0, "vignette": 0})
    graded, = effects(InputImpl.VideoFromFile(tagged_path), 0, 0, 0, 0, 0, color_grade=invert)
    graded_parts = graded.get_components()
    before = InputImpl.VideoFromFile(tagged_path).get_components()
    assert graded_parts.frame_rate == before.frame_rate and graded_parts.audio["sample_rate"] == 48000
    assert torch.allclose(graded_parts.images.mean((1, 2, 3)), 1 - before.images.mean((1, 2, 3)), atol=0.03)
    faded, = effects(InputImpl.VideoFromFile(tagged_path), 0, 0, 0, 0, 0, logo, "center", 30,
                     start_seconds=1, start_black=100, end_seconds=1, end_black=100)
    parts = faded.get_components()
    assert len(parts.images) == 6 and parts.audio["sample_rate"] == 48000
    assert parts.images[[0, -1]].max() < 0.05 and parts.images[2].mean() > 0.3
    pattern = torch.arange(65).remainder(2).float().view(1, 1, 65, 1).expand(9, 64, 65, 3).contiguous()
    pattern_clip = InputImpl.VideoFromComponents(Types.VideoComponents(images=pattern, frame_rate=Fraction(10)))
    changed = effects(pattern_clip, 0, 0, 0, 0, 0, start_seconds=0.2, start_blur=100,
                      end_seconds=0.4, end_black=50, end_blur=100)[0].get_components().images
    assert changed[0].std() < changed[1].std() < changed[2].std()
    assert torch.equal(changed[2:5], pattern[2:5]) and changed[-1].std() < 0.01
    assert abs(changed[-1].mean() - 0.25) < 0.01 and pattern[0].max() == 1
    def linear_rife(batch, multiplier):
        samples = [a + (b - a) * (step / multiplier)
                   for a, b in zip(batch, batch[1:]) for step in range(multiplier)]
        return [*samples, batch[-1]]
    with patch.object(video_effects, "_rife", side_effect=linear_rife):
        for fps in (30, 48, 60):
            output, = effects(InputImpl.VideoFromFile(tagged_path), 60, fps, 180, 20, 42)
            parts = output.get_components()
            assert parts.frame_rate == fps and len(parts.images) == round(6 * fps / 24)
            assert parts.audio["sample_rate"] == 48000
        source_video = NativeVideo.execute().result[0]
        a = effects(source_video, 60, 48, 180, 20, 42)[0].get_components()
        b = effects(source_video, 60, 48, 180, 20, 42)[0].get_components()
        assert len(a.images) == 12 and torch.equal(a.images, b.images)
        assert torch.equal(a.audio["waveform"], source_video.get_components().audio["waveform"])
        fade = effects(source_video, 0, 48, 0, 0, 0, end_seconds=0.125, end_black=100)[0].get_components()
        assert len(fade.images) == 12 and not fade.images[-1].any()
        assert torch.allclose(fade.images[-4], source_video.get_components().images[4] * 0.5)
        # A hard cut straddling a batch boundary must never dissolve into gray.
        sequence = [(torch.full((1, 1, 1), float(i >= 25)).numpy(), i in (0, 25)) for i in range(61)]
        for ratio in (Fraction(5, 2), Fraction(1001, 400), Fraction(2)):
            samples = list(video_effects._interpolate(sequence, ratio))
            assert len(samples) == round(61 * ratio)
            assert all(value.item() in (0, 1) for value, _ in samples)
            assert sum(cut for _, cut in samples) == 2
    flicker = [torch.full((32, 48, 3), 0.4 + (i % 2) * 0.1).numpy() for i in range(8)]
    smoothed = [frame.mean() for frame, _ in video_effects._shots(flicker, 100)]
    assert abs(smoothed[2] - smoothed[3]) < 0.01
    frames, sound = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3VideoReference"]().prepare(
        InputImpl.VideoFromFile(tagged_path), 124, True)
    assert len(frames) == 5 and sound["waveform"].shape[-1] == 10000

    # Keep the largest subject, leave the original intact and release only the SAM3 weights.
    isolate = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3Identity"]().isolate
    image = torch.ones(1, 100, 120, 3)
    masks = torch.zeros(2, 100, 120)
    masks[0, :10, :10] = 1
    masks[1, 10:90, 40:80] = 1
    sam, sam_clip = Mock(), Mock()
    with patch.object(h3_continuation, "_unload_weights") as release:
        identity, = isolate(image, masks, sam, sam_clip)
        assert release.call_args_list == [call(sam, "SAM3"), call(sam_clip.patcher, "SAM3 text encoder")]
        assert identity.shape == (1, 90, 50, 3)
        assert (identity[:, 0] == 0.5).all() and (identity[:, 45, 25] == 1).all()
        assert (image == 1).all()
        try:
            isolate(image, torch.zeros_like(masks), sam, sam_clip)
            raise AssertionError("Expected a no-person error")
        except ValueError as exc:
            assert "Identity only" in str(exc)

    for level, size in [("fast", (320, 576)), ("balanced", (448, 800)), ("quality", (576, 1024)), ("native", (768, 1344))]:
        assert h3_continuation._reference_canvas(2160, 3840, level) == size
        assert h3_continuation._reference_canvas(3840, 2160, level) == size[::-1]
        assert h3_continuation._reference_canvas(64, 96, level) == (64, 96)

    # A 50 fps portrait reference must not materialize the full source at its native rate.
    portrait = str(Path(directory) / "portrait.mp4")
    ramp = torch.linspace(0, 1, 100).view(-1, 1, 1, 1).expand(-1, 96, 64, 3).contiguous()
    tone = torch.zeros(1, 2, 96000)
    tone[..., 48000:72000] = torch.sin(torch.arange(24000) * 0.1) * 0.4
    InputImpl.VideoFromComponents(Types.VideoComponents(
        images=ramp, frame_rate=Fraction(50),
        audio={"waveform": tone, "sample_rate": 48000})).save_to(
        portrait, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)
    last, = ARCSHIFT_WORKFLOW_NODES["ArcshiftLastVideoFrame"]().load("portrait.mp4", "")
    assert last.shape == (1, 96, 64, 3) and last.mean() > 0.99
    prepare = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3VideoReference"]().prepare
    with patch.object(InputImpl.VideoFromFile, "get_components", side_effect=AssertionError("full decode")):
        reference = InputImpl.VideoFromFile(portrait)
        frames, sound = prepare(reference, 124, True)
        assert frames.shape == (39, 96, 64, 3)
        assert abs(float(frames[24].mean()) - 0.5) < 0.03
        assert sound["waveform"].shape == (1, 2, 78000)
        assert sound["waveform"][..., :44000].abs().max() < 0.01
        assert sound["waveform"][..., 50000:70000].abs().max() > 0.2
        with patch.dict(h3_continuation.REFERENCE_SIZES, fast=(32, 64)):
            reduced, reduced_audio = prepare(reference, 124, True, "fast")
            assert reduced.shape == (39, 64, 32, 3)
            assert abs(float(reduced[24].mean()) - 0.5) < 0.03
            assert torch.equal(sound["waveform"], reduced_audio["waveform"])
        with patch.object(h3_continuation, "_clip_audio", side_effect=AssertionError("unnecessary audio decode")):
            muted, audio = prepare(reference, 22, False)
            assert audio is None and torch.equal(muted, frames[:22])
            with patch.object(h3_continuation, "adapt_canvas", return_value=(32, 64)):
                smaller, _ = prepare(reference, 22, False)
                assert smaller.shape == (22, 64, 32, 3)
                assert abs(float(smaller[12].mean()) - 0.25) < 0.03
        segment = reference.as_trimmed(start_time=1, duration=0.95)
        trimmed, sound = prepare(segment, 22, True)
        assert torch.equal(trimmed[0], frames[24])
        assert sound["waveform"].shape == (1, 2, 44000)
        assert sound["waveform"][..., :10000].abs().max() > 0.2

    test_clip = str(Path(directory) / "import.mp4")
    InputImpl.VideoFromComponents(Types.VideoComponents(
        images=torch.zeros(60, 32, 64, 3), frame_rate=Fraction(30),
        audio={"waveform": torch.zeros(1, 2, 96000), "sample_rate": 48000})).save_to(
        test_clip, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)

    for length in (24000, 384000, 384001, 992000, 48000 * 600):
        sections = list(soundtrack.windows(length))
        assert sections[0][0] == 0 and sections[-1][1] == length
        assert all(0 < end - start <= 8 * soundtrack.RATE for start, end in sections)
        assert all(a[1] - b[0] == soundtrack.OVERLAP for a, b in zip(sections, sections[1:]))
    with patch.object(soundtrack, "clearvoice", return_value=lambda audio: audio["waveform"][0, 0]):
        node = soundtrack.ArcshiftEnhanceVideoAudio()
        preview, = node.enhance(0, False, "", 42, filename="import.mp4")
        assert not list(Path(directory).glob("EnhancedAudio*.mp4"))
        uploaded, = node.enhance(0, False, "", 42, video=InputImpl.VideoFromFile(test_clip))
        assert uploaded.get_dimensions() == preview.get_dimensions()
        mixed = soundtrack.ArcshiftSaveEnhancedAudio().save(preview, "EnhancedAudio", True, {"test": 1})
    with av.open(str(Path(directory) / mixed["ui"]["images"][0]["filename"])) as enhanced:
        assert enhanced.streams.video[0].frames == 60
        assert enhanced.streams.audio[0].duration == 96000

    def encode_picture(images):
        assert images.shape == (39, 64, 64, 3)
        return torch.zeros(1, 24, 12, 4, 4)

    def encode_audio(waveform):
        assert waveform.shape == (1, 52000, 2)
        return torch.zeros(1, 32, 2, 65)

    imported, imported_timing = ARCSHIFT_WORKFLOW_NODES["ArcshiftH3ImportClip"]().prepare(
        InputImpl.VideoFromFile(test_clip), SimpleNamespace(encode=encode_picture),
        SimpleNamespace(encode=encode_audio), "model", 64, 64, 39, 2)
    assert imported_timing["timeline_end"] == 39 and imported["h3_continuation"]["has_audio"]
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
