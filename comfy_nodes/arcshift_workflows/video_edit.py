"""Bridge H3 Context Loop and SAM 3 tracks to Arcshift's review flow."""

import hashlib
import inspect
import json
import re
import stat
import sys
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from weakref import WeakKeyDictionary


def _recognize_director_guides():
    """Motion Director keeps the legacy signature even on native Add Guide builds."""
    from comfy.ldm.minimax import model

    layout = getattr(model, "PackedLayout", None)
    init = getattr(layout, "__init__", None)
    owner = getattr(init, "__module__", "") or ""
    marker = "_h3_motion_context_native_guides"
    if not owner.endswith("ComfyUI-MiniMax-H3-Motion-Director.patches.h3_layout") or getattr(init, marker, False):
        return
    director = sys.modules.get(owner)
    original = getattr(director, "_orig_init", None)
    if (getattr(director, "_patched_init", None) is not init
            or getattr(original, "__module__", None) != model.__name__
            or "frame_count" in inspect.signature(original).parameters
            or not director.native_guides_available()):
        return

    # Check that a native interior guide with an audio reference keeps its
    # exact placement. Advertise the shared Context Loop capability only then.
    import torch
    args = (7, 7, 22, 38, 16)
    guide = {"resolved_frame_index": 3, "latent": torch.zeros(1, 1, 1, 1, 1)}
    refs = [{"kind": "audio", "ref_audio_t": 8}]
    core = layout.__new__(layout)
    original(core, *args, keyframes=[guide], refs=refs)
    wrapped = layout(*args, keyframes=[guide], refs=refs)
    if core.segments == wrapped.segments and torch.equal(core.position_ids, wrapped.position_ids):
        setattr(init, marker, True)


class ArcshiftEditVideo:
    @classmethod
    def VALIDATE_INPUTS(cls):
        # Run after extensions have loaded, before the upstream H3 preflight.
        _recognize_director_guides()
        return True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"path": ("STRING", {"forceInput": True})}}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "open_video"
    CATEGORY = "Arcshift/Video"

    def open_video(self, path):
        import folder_paths
        from comfy_api.latest import InputImpl

        # Context Loop resolves the configured output directory before assembly.
        # Trust that root, but never follow links supplied inside an edit.
        output = Path(folder_paths.get_output_directory()).absolute()
        root = output.resolve(strict=True)
        movie = Path(path)
        base = output if movie.is_relative_to(output) else root
        if not movie.is_relative_to(base):
            raise ValueError("The assembled video is outside ComfyUI's output directory.")
        parts = movie.relative_to(base).parts
        if (len(parts) < 3 or parts[0] != "h3_chains"
                or not re.fullmatch(r"arcshift_[0-9a-f]{16}", parts[1])
                or any(p == ".." or ":" in p for p in parts)
                or not re.fullmatch(r"ArcshiftEdit(?:_[0-9]+)?[.]mp4", parts[-1])):
            raise ValueError("Expected an assembled MP4 in an Arcshift H3 run.")
        movie = root
        for part in parts:
            movie = movie / part
            info = movie.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError("Linked paths inside an H3 run are not supported.")
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("The assembled video is not a regular file.")
        return (InputImpl.VideoFromFile(str(movie)),)


class ArcshiftEditDescribe:
    """Cache only the text. H3 supplies the actual reference or shot frames, including role markings."""

    _cache = OrderedDict()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip": ("CLIP", {"lazy": True}), "model_name": ("STRING",),
                             "prompt": ("STRING", {"multiline": True}), "image": ("IMAGE",),
                             "max_length": ("INT", {"default": 120, "min": 1, "max": 500})}}

    RETURN_TYPES = ("STRING",)
    FUNCTION = "describe"
    CATEGORY = "Arcshift/Video"

    @staticmethod
    def _key(model_name, prompt, image, max_length):
        import torch

        pixels = image.detach().contiguous().view(torch.uint8).cpu().numpy()
        return (model_name, prompt, max_length, tuple(image.shape), image.dtype, hashlib.sha256(pixels).digest())

    def check_lazy_status(self, clip, **inputs):
        if clip is None and self._key(**inputs) not in self._cache:
            return ["clip"]
        return []

    def describe(self, clip, **inputs):
        import nodes

        key = self._key(**inputs)
        if key in self._cache:
            self._cache.move_to_end(key)
            return (self._cache[key],)
        result = nodes.NODE_CLASS_MAPPINGS["TextGenerate"].execute(
            clip=clip, prompt=inputs["prompt"], image=inputs["image"], max_length=inputs["max_length"],
            sampling_mode={"sampling_mode": "off"}, thinking=False, use_default_template=True, mtp="auto")
        text = result.result[0]
        if text:
            self._cache[key] = text
            if len(self._cache) > 128:
                self._cache.popitem(last=False)
        return (text,)


class ArcshiftEditMask:
    """Binary diamond expansion and four-connected hole filling for H3 masks."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"mask": ("MASK",),
                             "expand": ("INT", {"default": 40, "min": 0, "max": 120}),
                             "flip_input": ("BOOLEAN", {"default": False})}}

    RETURN_TYPES = ("MASK",)
    FUNCTION = "expand_mask"
    CATEGORY = "Arcshift/Video"

    def expand_mask(self, mask, expand, flip_input):
        import cv2
        import numpy as np
        import torch
        from comfy.model_management import throw_exception_if_processing_interrupted

        frames = mask.detach().float().cpu().numpy()
        result = np.empty(frames.shape, dtype=np.float32)

        def grow(index):
            frame = frames[index]
            outside = (frame >= 1 if flip_input else frame <= 0).astype(np.uint8)
            # One L1 distance transform replaces expand passes with a 3x3 cross.
            if expand:
                outside = cv2.distanceTransform(outside, cv2.DIST_L1, 3, dstType=cv2.CV_8U)
            binary = (outside <= expand).astype(np.uint8)
            # A border gives the flood fill an exterior seed even at full bleed.
            padded = cv2.copyMakeBorder(binary, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
            cv2.floodFill(padded, None, (0, 0), 2, flags=4)
            result[index] = padded[1:-1, 1:-1] != 2

        with ThreadPoolExecutor(max_workers=4) as pool:
            for first in range(0, len(frames), 16):
                throw_exception_if_processing_interrupted()
                list(pool.map(grow, range(first, min(first + 16, len(frames)))))
        return (torch.from_numpy(result),)


class ArcshiftEditTracker:
    """Keep packed tracks across ComfyUI prompts, independent of H3 render settings."""

    _cache = OrderedDict()
    _limit = 512 * 1024 * 1024

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"cache_key": ("STRING",),
                             "images": ("IMAGE", {"lazy": True}),
                             "model": ("MODEL", {"lazy": True}),
                             "detect_interval": ("INT", {"default": 4, "min": 1, "max": 8}),
                             "detection_threshold": ("FLOAT", {"default": 0.35, "min": 0, "max": 1}),
                             "max_objects": ("INT", {"default": 0, "min": 0, "max": 64})},
                "optional": {"reuse_signature": ("STRING", {"default": ""}),
                             "conditioning": ("CONDITIONING", {"lazy": True}),
                             "initial_mask": ("MASK", {"lazy": True})}}

    RETURN_TYPES = ("SAM3_TRACK_DATA",)
    FUNCTION = "track"
    CATEGORY = "Arcshift/Video"

    def check_lazy_status(self, cache_key, reuse_signature="", **inputs):
        # On a hit even the SAM checkpoint and text encoder can stay unloaded.
        if reuse_signature or cache_key in self._cache:
            return []
        return [key for key, value in inputs.items() if value is None]

    def track(self, cache_key, reuse_signature="", **inputs):
        import nodes

        cache = self._cache
        if reuse_signature and cache.get(cache_key, {}).get("arcshift_signature") != reuse_signature:
            raise ValueError("This object selection has expired. Preview tracking again and select the objects.")
        if cache_key in cache:
            cache.move_to_end(cache_key)
            return (cache[cache_key],)

        tracker = nodes.NODE_CLASS_MAPPINGS["SAM3_VideoTrack"]
        tracks = dict(tracker.execute(**inputs).result[0])
        masks = tracks["packed_masks"]
        if masks is not None:
            masks = masks.detach().cpu().contiguous()
            tracks["packed_masks"] = masks
        size = masks.nbytes if masks is not None else 0
        tracks["arcshift_signature"] = hashlib.sha256(masks.numpy() if size else b"").hexdigest()
        tracks["arcshift_cached"] = size <= self._limit
        if tracks["arcshift_cached"]:
            cache[cache_key] = tracks
            while len(cache) > 6 or sum(t["packed_masks"].nbytes for t in cache.values()
                                        if t["packed_masks"] is not None) > self._limit:
                cache.popitem(last=False)
        return (tracks,)


def _mask_layout(masks):
    # Limit each transfer to one second or 4 MiB, whichever comes first.
    _, count, height, stride = masks.shape
    batch = max(1, min(24, (4 << 20) // (count * height * stride)))
    return {"width": stride * 8, "height": height, "batch": batch}


async def _preview_masks(request):
    from aiohttp import web

    signature = request.match_info["signature"]
    start = int(request.match_info["start"])
    # The prompt worker can evict tracks while the web thread serves a preview.
    for data in list(ArcshiftEditTracker._cache.values()):
        masks = data["packed_masks"]
        if data["arcshift_signature"] == signature and masks is not None and 0 <= start < len(masks):
            batch = _mask_layout(masks)["batch"]
            return web.Response(body=masks[start:start + batch].numpy().tobytes(),
                                headers={"Cache-Control": "no-store"})
    raise web.HTTPNotFound()


_server = getattr(getattr(sys.modules.get("server"), "PromptServer", None), "instance", None)
if _server is not None:
    _path = r"/arcshift/video-edit/masks/{signature:[a-f0-9]{64}}/{start:[0-9]{1,8}}"
    if not any(route.path == _path for route in _server.routes):
        _server.routes.get(_path)(_preview_masks)


class ArcshiftEditTracks:
    """Keep the preview's track numbers stable when the H3 loop splits a video."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"tracks": ("SAM3_TRACK_DATA",)},
                "optional": {"selection": ("STRING", {"default": ""}),
                             "objects": ("STRING", {"default": ""}),
                             "signature": ("STRING", {"default": ""}),
                             "start": ("INT", {"min": 0, "default": 0}),
                             "length": ("INT", {"min": 0, "default": 0})}}

    RETURN_TYPES = ("SAM3_TRACK_DATA", "STRING")
    FUNCTION = "select"
    CATEGORY = "Arcshift/Video"
    OUTPUT_NODE = True

    def select(self, tracks, selection="", signature="", start=0, length=0, objects=""):
        masks = tracks["packed_masks"]
        count = 0 if masks is None else masks.shape[1]
        digest = tracks.get("arcshift_signature")
        if not length or selection or objects:
            digest = digest or hashlib.sha256(masks.cpu().contiguous().numpy() if count else b"").hexdigest()
        if not length and not selection and not objects:
            cached = tracks.get("arcshift_cached", False)
            ui = {"count": [count], "signature": [digest], "frames": [tracks["n_frames"]], "cached": [cached]}
            if cached and count:
                ui["mask_layout"] = [_mask_layout(masks)]
            return {"ui": ui, "result": (tracks, "[]")}
        if not count:
            raise ValueError("No subjects found. Try a different target, range or tracking speed.")
        if length < 1 or start + length > masks.shape[0]:
            raise ValueError("The selected tracks do not cover this clip.")
        clip = dict(tracks, packed_masks=masks[start:start + length], n_frames=length)
        if objects:
            ids = json.loads(objects)
            if (selection or signature != digest or not isinstance(ids, list) or not ids
                    or any(type(i) is not int or not 0 <= i < count for i in ids) or len(set(ids)) != len(ids)):
                raise ValueError("The tracked objects have changed. Preview tracking again.")
            if ids != list(range(count)):
                clip["packed_masks"] = clip["packed_masks"][:, ids]
                if tracks.get("scores"):
                    clip["scores"] = [tracks["scores"][i] for i in ids]
        if not selection:
            return (clip, "[]")
        roles = json.loads(selection)
        if (signature != digest or not isinstance(roles, list) or len(roles) != count
                or not any(roles) or any(type(role) is not int or not 0 <= role <= 4 for role in roles)):
            raise ValueError("The tracked subjects have changed. Run Find people again.")
        labels = [{"track": i, "role": role, "start": 0, "end": length}
                  for i, role in enumerate(roles) if role]
        return (clip, json.dumps(labels))


class ArcshiftH3EditMasks:
    """One small timeline per execution, shared by the recursive H3 segments."""

    _runs = WeakKeyDictionary()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "hidden": {"dynprompt": "DYNPROMPT", "unique_id": "UNIQUE_ID"}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    RETURN_TYPES = ("ARCSHIFT_H3_EDIT_MASKS",)
    FUNCTION = "begin"
    CATEGORY = "Arcshift/Video"

    def begin(self, dynprompt, unique_id):
        # With the node cache off, ComfyUI re-executes this input in every recursive expansion.
        return (self._runs.setdefault(dynprompt, {}).setdefault(unique_id, {}),)


class ArcshiftH3EditSegment:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"masks": ("ARCSHIFT_H3_EDIT_MASKS",), "segment": ("H3_CHAIN_SEGMENT",),
                             "latent": ("LATENT",), "trim_frames": ("INT", {"forceInput": True}),
                             "start": ("INT", {"forceInput": True})}}

    RETURN_TYPES = ("H3_CHAIN_SEGMENT",)
    FUNCTION = "record"
    CATEGORY = "Arcshift/Video"

    def record(self, masks, segment, latent, trim_frames, start):
        import numpy as np
        from comfy.ldm.minimax.model import FRAME_PER_TOKEN

        # Read the same video noise mask as the sampler, after Context Loop applies overlap protection.
        noise = latent.get("noise_mask")
        if noise is None:
            raise ValueError("Object Edit needs the H3 sampling mask. Turn off Keep original detail to use H3 alone.")
        video = noise.unbind()[0]
        if video.ndim != 5 or video.shape[:2] != (1, 1):
            raise ValueError("Unexpected H3 video mask layout.")
        _, _, steps, h, w = video.shape
        if not steps or not h or not w or h % 2 or w % 2:
            raise ValueError("Invalid H3 mask grid.")
        # MiniMaxH3._token_grid_masks takes the maximum of each 2x2 latent patch.
        grid = video[0, 0].detach().float().cpu().numpy()
        cells = grid.reshape(steps, h // 2, 2, w // 2, 2).max(axis=(2, 4))
        if not np.isfinite(cells).all():
            raise ValueError("Invalid H3 mask values.")
        cells = np.ceil(cells.clip(0, 1) * 256) / 256
        # The causal VAE groups frames as 1,4,4,4,4. Trim after expansion, just like Loop Trim.
        frames = [cell for i, cell in enumerate(cells) for _ in range(FRAME_PER_TOKEN[i % len(FRAME_PER_TOKEN)])]
        if (len(frames) != int(segment["raw_frames"]) or not 0 <= trim_frames < len(frames)
                or len(frames) - trim_frames != int(segment["delivered_frames"])):
            raise ValueError("The H3 mask duration does not match the saved segment.")
        masks[int(segment["index"])] = (start + trim_frames, frames[trim_frames:])
        return (segment,)


def _h3_weights(cell, size):
    import cv2
    import numpy as np

    if not cell.any():
        return None
    # Keep every generated pixel opaque. Only fade outwards, over half a token.
    alpha = cv2.resize(cell, size, interpolation=cv2.INTER_NEAREST)
    outside = (alpha == 0).astype(np.uint8)
    distance = cv2.distanceTransform(outside, cv2.DIST_L2, 5)
    radius = max(1.0, 0.5 * min(size[0] / cell.shape[1], size[1] / cell.shape[0]))
    fade = (1 - distance / radius).clip(0, 1)
    alpha[outside != 0] = (fade * fade * (3 - 2 * fade))[outside != 0]
    x, y, w, h = cv2.boundingRect((alpha > 0).astype(np.uint8))
    region = np.s_[y:y + h, x:x + w]
    edited = np.ascontiguousarray(alpha[region])
    return region, 1 - edited, edited


def _h3_rtx_crop(timeline, render_size, output_size):
    """Use a fixed window so moving masks never change the VSR scale or origin."""
    import cv2
    import numpy as np

    x, y, w, h = cv2.boundingRect(np.logical_or.reduce(timeline, axis=0).astype(np.uint8))
    if not w:
        return None

    def span(start, length, axis):
        rendered, output = render_size[axis], output_size[axis]
        # Include the half-token fade and nearby H3 pixels for the upscaler.
        a = max(0, (start - 2) * 32)
        b = min(rendered, (start + length + 2) * 32)
        return slice(a, b), slice(round(a * output / rendered), round(b * output / rendered))

    rx, ox = span(x, w, 0)
    ry, oy = span(y, h, 1)
    return (ry, rx), (oy, ox)


@contextmanager
def _h3_rtx_upscaler(quality, timeline, render_size, output_size):
    if quality == "OFF" or min(render_size) >= min(output_size):
        yield None
        return
    crop = _h3_rtx_crop(timeline, render_size, output_size)
    if crop is None:
        yield None
        return

    import cv2
    import torch
    from comfy.model_management import get_torch_device

    try:
        import nvvfx
    except (ImportError, OSError) as exc:
        raise RuntimeError("Upscale masked area requires NVIDIA RTX VSR. Install the NVIDIA RTX nodes and restart ComfyUI.") from exc
    device = get_torch_device()
    if device.type != "cuda":
        raise RuntimeError("Upscale masked area requires an NVIDIA RTX GPU. Turn it off to use standard resizing.")
    source, target = crop
    height, width = (s.stop - s.start for s in target)
    # Use the same NVIDIA effect as RTXVideoSuperResolution, keeping one session instead of a full video tensor.
    with nvvfx.VideoSuperRes(nvvfx.effects.QualityLevel[quality], device=device.index or 0) as sr:
        sr.output_width = min(8192, 4 * (source[1].stop - source[1].start), round(width / 8) * 8)
        sr.output_height = min(8192, 4 * (source[0].stop - source[0].start), round(height / 8) * 8)
        sr.load()

        def upscale(edited, region):
            image = torch.from_numpy(edited[source]).movedim(-1, 0).contiguous().to(device, torch.float32).div_(255)
            result = torch.from_dlpack(sr.run(image).image)
            # The next run reuses NVIDIA's buffer. Copy the RGB bytes before advancing.
            patch = result.mul(255).round_().clamp_(0, 255).byte().movedim(0, -1).contiguous().cpu().numpy()
            if patch.shape[:2] != (height, width):
                patch = cv2.resize(patch, (width, height), interpolation=cv2.INTER_CUBIC)
            rows, cols = region
            top, left = target[0].start, target[1].start
            return patch[rows.start - top:rows.stop - top, cols.start - left:cols.stop - left]

        yield upscale


_FACE_MODELS = Path.home() / ".insightface" / "models" / "buffalo_l"


def _face_protector():
    """Detect on the untouched source. Load only geometry models, once per clip."""
    import cv2
    import numpy as np
    import onnxruntime as ort
    from insightface.app.common import Face
    from insightface.model_zoo.landmark import Landmark
    from insightface.model_zoo.retinaface import RetinaFace

    def load(cls, name):
        path = str(_FACE_MODELS / name)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        # The detector advertises fixed output sizes even for smaller dynamic inputs.
        options.log_severity_level = 3
        session = ort.InferenceSession(path, options, providers=["CPUExecutionProvider"])
        return cls(path, session=session)

    detector = load(RetinaFace, "det_10g.onnx")
    landmarks = load(Landmark, "2d106det.onnx")

    def protect(original, weights):
        region, keep, edit = weights
        rows, cols = region
        image = cv2.cvtColor(original, cv2.COLOR_RGB2BGR)
        boxes, keys = detector.detect(image, input_size=(320, 320))
        if not len(boxes):
            boxes, keys = detector.detect(image, input_size=(640, 640))
        for i, box in enumerate(boxes):
            x0, y0, x1, y1 = box[:4]
            radius = max(3, round((x1 - x0) * 0.06))
            pad = radius * 2
            left, right = max(cols.start, int(x0) - pad), min(cols.stop, int(x1) + pad)
            top, bottom = max(rows.start, int(y0) - pad), min(rows.stop, int(y1) + pad)
            if right <= left or bottom <= top:
                continue
            roi = np.s_[top - rows.start:bottom - rows.start, left - cols.start:right - cols.start]
            if not edit[roi].any():
                continue
            points = landmarks.get(image, Face(bbox=box[:4]))
            # Follow head tilt up from the eyes to the forehead. Keep the jaw outline below.
            eyes = keys[i, :2]
            forehead = eyes + 0.8 * (eyes.mean(axis=0) - keys[i, 3:5].mean(axis=0))
            contour = np.rint(np.vstack((points, forehead)) - (left, top)).astype(np.int32)
            outside = np.ones((bottom - top, right - left), np.uint8)
            cv2.fillConvexPoly(outside, cv2.convexHull(contour), 0)
            distance = cv2.distanceTransform(outside, cv2.DIST_L2, 5)
            fade = (distance / radius - 0.25).clip(0, 1)
            # H3 weights may be shared by four frames. Never change the cached arrays.
            if edit is weights[2]:
                keep, edit = keep.copy(), edit.copy()
            edit[roi] *= fade * fade * (3 - 2 * fade)
            keep[roi] = 1 - edit[roi]
        return region, keep, edit

    return protect


class ArcshiftH3EditComposite:
    @classmethod
    def INPUT_TYPES(cls):
        optional = {"rtx_quality": (["OFF", "LOW", "MEDIUM", "HIGH", "ULTRA"], {"default": "OFF"})}
        if all((_FACE_MODELS / f).is_file() for f in ("det_10g.onnx", "2d106det.onnx")):
            optional["protect_faces"] = (["OFF", "ON"], {"default": "OFF"})
        return {"required": {"video": ("VIDEO",), "source": ("IMAGE",), "masks": ("ARCSHIFT_H3_EDIT_MASKS",)},
                "optional": optional}

    RETURN_TYPES = ("VIDEO",)
    FUNCTION = "composite"
    CATEGORY = "Arcshift/Video"

    def composite(self, video, source, masks, rtx_quality="OFF", protect_faces="OFF"):
        import av
        import cv2
        from comfy.model_management import throw_exception_if_processing_interrupted
        from comfy.utils import ProgressBar
        from .video_effects import _stream

        timeline = []
        for index in range(1, len(masks) + 1):
            if index not in masks or masks[index][0] != len(timeline):
                raise ValueError("The H3 edit has a gap or duplicate frames at a segment boundary.")
            timeline.extend(masks[index][1])
        if not timeline or len(timeline) > len(source):
            raise ValueError("The H3 masks do not match the selected source clip.")

        size = (source.shape[2], source.shape[1])

        def process(frames):
            progress = ProgressBar(len(timeline))
            protect = _face_protector() if protect_faces == "ON" else None
            previous = None
            count = 0
            for i, frame in enumerate(frames):
                throw_exception_if_processing_interrupted()
                if i >= len(timeline):
                    raise ValueError("H3 produced more frames than the edit mask covers.")
                cell = timeline[i]
                if cell is not previous:
                    weights = _h3_weights(cell, size)
                    previous = cell
                original = cv2.convertScaleAbs(source[i, ..., :3].detach().float().cpu().numpy(), alpha=255)
                if weights is not None:
                    region, keep, edit = protect(original, weights) if protect else weights
                    if upscale is None:
                        method = cv2.INTER_AREA if frame.shape[1] > size[0] else cv2.INTER_CUBIC
                        patch = cv2.resize(frame, size, interpolation=method)[region]
                    else:
                        patch = upscale(frame, region)
                    cv2.blendLinear(original[region], patch, keep, edit, dst=original[region])
                yield original
                count += 1
                progress.update(1)
            if count != len(timeline):
                raise ValueError("H3 produced fewer frames than its edit masks.")

        with av.open(video.get_stream_source()) as movie:
            stream = movie.streams.video[0]
            if stream.average_rate != 24 or (stream.frames and stream.frames != len(timeline)):
                raise ValueError("The H3 edit must match its 24 fps mask timeline.")
            if any((cell.shape[1] * 32, cell.shape[0] * 32) != (stream.width, stream.height) for cell in timeline):
                raise ValueError("The H3 mask grid does not match the edited video size.")
            with _h3_rtx_upscaler(rtx_quality, timeline, (stream.width, stream.height), size) as upscale:
                return (_stream(movie, stream.average_rate, process, 0, output_size=size),)


NODE_CLASS_MAPPINGS = {"ArcshiftEditVideo": ArcshiftEditVideo, "ArcshiftEditTracks": ArcshiftEditTracks,
                       "ArcshiftEditDescribe": ArcshiftEditDescribe,
                       "ArcshiftH3EditMasks": ArcshiftH3EditMasks, "ArcshiftH3EditSegment": ArcshiftH3EditSegment,
                       "ArcshiftH3EditComposite": ArcshiftH3EditComposite,
                       "ArcshiftEditTracker": ArcshiftEditTracker, "ArcshiftEditMask": ArcshiftEditMask}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftEditVideo": "Arcshift · Open H3 Edit", "ArcshiftEditTracks": "Arcshift · Select Tracks",
                              "ArcshiftH3EditMasks": "Arcshift · Start H3 Edit Masks",
                              "ArcshiftH3EditSegment": "Arcshift · Collect H3 Edit Masks",
                              "ArcshiftH3EditComposite": "Arcshift · Keep Original Detail",
                              "ArcshiftEditDescribe": "Arcshift · Describe Video Edit",
                              "ArcshiftEditTracker": "Arcshift · Track Video", "ArcshiftEditMask": "Arcshift · Expand Video Mask"}
