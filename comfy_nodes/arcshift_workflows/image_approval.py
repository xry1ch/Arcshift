import asyncio
import tempfile
import threading
import uuid

import comfy.model_management
import nodes
from comfy_execution.utils import get_executing_context

try:
    from aiohttp import web
    from server import PromptServer
except ImportError:
    web = None
    PromptServer = None


APPROVAL_EVENT = "arcshift-image-approval"
RESOLVED_EVENT = "arcshift-image-approval-resolved"
_PENDING_APPROVALS = {}
_PENDING_APPROVALS_LOCK = threading.Lock()


class _PendingApproval:
    def __init__(
        self,
        request_id,
        node_id,
        prompt_id,
        images,
        client_id,
        loop,
        future,
        enhanced_prompt=None,
    ):
        self.request_id = request_id
        self.node_id = str(node_id)
        self.prompt_id = prompt_id
        self.images = images
        self.client_id = client_id
        self.loop = loop
        self.future = future
        self.enhanced_prompt = enhanced_prompt
        self.decision = None

    def payload(self):
        return {
            "request_id": self.request_id,
            "node_id": self.node_id,
            "prompt_id": self.prompt_id,
            "images": self.images,
            **({"enhanced_prompt": self.enhanced_prompt} if self.enhanced_prompt else {}),
        }


def _finish_future(future, decision):
    if not future.done():
        future.set_result(decision)


def _resolve_approval(request_id, decision):
    if decision not in {"accept", "deny"}:
        return None, "invalid"

    with _PENDING_APPROVALS_LOCK:
        approval = _PENDING_APPROVALS.get(str(request_id))
        if approval is None:
            return None, "missing"
        if approval.decision is not None:
            return approval, "resolved"
        approval.decision = decision

    approval.loop.call_soon_threadsafe(
        _finish_future, approval.future, decision
    )
    return approval, "ok"


def _pending_payloads():
    with _PENDING_APPROVALS_LOCK:
        return [
            approval.payload()
            for approval in _PENDING_APPROVALS.values()
            if approval.decision is None
        ]


def _send_event(event, payload, client_id=None):
    prompt_server = getattr(PromptServer, "instance", None)
    if prompt_server is None:
        raise RuntimeError("ComfyUI's prompt server is unavailable.")
    prompt_server.send_sync(event, payload, client_id)


if web is not None:
    async def _get_pending_approvals(_request):
        return web.json_response({"pending": _pending_payloads()})


    async def _post_approval_decision(request):
        try:
            data = await request.json()
        except Exception:
            return web.json_response(
                {"error": "Request body must be JSON."}, status=400
            )
        if not isinstance(data, dict):
            return web.json_response(
                {"error": "Request body must be a JSON object."}, status=400
            )

        request_id = str(data.get("request_id", "")).strip()
        decision = str(data.get("decision", "")).strip().casefold()
        if not request_id or decision not in {"accept", "deny"}:
            return web.json_response(
                {"error": "request_id and an accept/deny decision are required."},
                status=400,
            )

        approval, status = _resolve_approval(request_id, decision)
        if status == "missing":
            return web.json_response(
                {"error": "This approval request is no longer pending."},
                status=404,
            )
        if status == "resolved":
            return web.json_response(
                {"error": "This approval request was already answered."},
                status=409,
            )

        _send_event(
            RESOLVED_EVENT,
            {
                "request_id": approval.request_id,
                "node_id": approval.node_id,
                "prompt_id": approval.prompt_id,
                "decision": decision,
            },
            approval.client_id,
        )
        return web.json_response({"ok": True, "decision": decision})


    prompt_server = getattr(PromptServer, "instance", None)
    if prompt_server is not None:
        routes = prompt_server.routes
        existing = {route.path for route in routes}
        for prefix in ("/arcshift/image-approval", "/framefield/image-approval"):
            if prefix + "/pending" not in existing:
                routes.get(prefix + "/pending")(_get_pending_approvals)
            if prefix + "/decision" not in existing:
                routes.post(prefix + "/decision")(_post_approval_decision)


class ArcshiftPreviewImage(nodes.PreviewImage):
    CATEGORY = "Arcshift/Image"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": super().INPUT_TYPES()["required"]}


class ArcshiftImageApproval:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"images": ("IMAGE",)},
            "optional": {"enhanced_prompt": ("STRING", {"forceInput": True})},
            "hidden": {"unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
    FUNCTION = "review_images"
    OUTPUT_NODE = True
    CATEGORY = "Arcshift/Image"
    DESCRIPTION = (
        "Pauses the prompt for a manual image decision. Accept passes the image "
        "downstream; Deny interrupts the prompt before downstream saving."
    )

    @classmethod
    def IS_CHANGED(cls, images=None, unique_id=None, **_kwargs):
        # A manual decision must be requested on every queued prompt, even when
        # the image input and the rest of the workflow are unchanged.
        return float("NaN")

    async def review_images(
        self,
        images,
        unique_id=None,
        preview_images=None,
        enhanced_prompt=None,
    ):
        prompt_server = getattr(PromptServer, "instance", None)
        if prompt_server is None:
            raise RuntimeError("ComfyUI's prompt server is unavailable.")

        context = get_executing_context()
        node_id = str(unique_id or (context.node_id if context else ""))
        prompt_id = context.prompt_id if context else None

        if preview_images is None:
            preview = ArcshiftPreviewImage().save_images(images)
            preview_images = preview.get("ui", {}).get("images", [])

        loop = asyncio.get_running_loop()
        future = loop.create_future()
        request_id = uuid.uuid4().hex
        approval = _PendingApproval(
            request_id=request_id,
            node_id=node_id,
            prompt_id=prompt_id,
            images=preview_images,
            client_id=prompt_server.client_id,
            loop=loop,
            future=future,
            enhanced_prompt=enhanced_prompt,
        )
        with _PENDING_APPROVALS_LOCK:
            _PENDING_APPROVALS[request_id] = approval

        decision = None
        try:
            _send_event(APPROVAL_EVENT, approval.payload(), approval.client_id)
            while decision is None:
                done, _pending = await asyncio.wait(
                    {future}, timeout=0.25
                )
                if done:
                    decision = future.result()
                else:
                    # Keep ComfyUI's normal Stop/Cancel control effective while
                    # this asynchronous node is waiting for a browser decision.
                    comfy.model_management.throw_exception_if_processing_interrupted()
        finally:
            with _PENDING_APPROVALS_LOCK:
                if _PENDING_APPROVALS.get(request_id) is approval:
                    del _PENDING_APPROVALS[request_id]
            if decision is None:
                try:
                    _send_event(
                        RESOLVED_EVENT,
                        {
                            "request_id": approval.request_id,
                            "node_id": approval.node_id,
                            "prompt_id": approval.prompt_id,
                            "decision": "cancel",
                        },
                        approval.client_id,
                    )
                except Exception:
                    # The original cancellation/error is more important than a
                    # best-effort browser status update.
                    pass

        if decision == "accept":
            # Auto-approved jobs may finish before the browser sees the review.
            if enhanced_prompt:
                return {"ui": {"enhanced_prompt": [enhanced_prompt]}, "result": (images,)}
            return (images,)

        # Raising ComfyUI's own interruption type stops this prompt cleanly and
        # guarantees that downstream Save Image nodes are not executed.
        raise comfy.model_management.InterruptProcessingException()


def _save_video_preview(video, directory, filename, optimize_crf=0):
    import av
    from pathlib import Path
    from comfy_api.latest import Types

    # ComfyUI's encoder can inherit input tags. Remux the encoded preview
    # before publishing it so the source tags stay out of the preview.
    with tempfile.TemporaryDirectory(dir=directory, prefix=".arcshift-preview-") as temporary:
        if optimize_crf and getattr(video, "_arcshift_optimized_crf", None) == optimize_crf:
            encoded_path = video.get_stream_source()
        else:
            encoded_path = str(Path(temporary) / filename)
            video.save_to(encoded_path, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264,
                          preset="slow" if optimize_crf else "ultrafast", crf=optimize_crf or 18)
        clean_path = str(Path(temporary) / "clean.mp4")
        with av.open(encoded_path) as source, av.open(clean_path, "w", options={"movflags": "faststart"}) as clean:
            streams = {}
            for stream in source.streams:
                if stream.type in ("audio", "video"):
                    output_stream = clean.add_stream_from_template(stream)
                    output_stream.metadata.clear()
                    streams[stream.index] = output_stream
            for packet in source.demux():
                output_stream = streams.get(packet.stream.index)
                if output_stream is not None and packet.dts is not None:
                    packet.stream = output_stream
                    clean.mux(packet)
        Path(clean_path).replace(Path(directory) / filename)


class ArcshiftVideoApproval(ArcshiftImageApproval):
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video": ("VIDEO",)}, "hidden": {"unique_id": "UNIQUE_ID"},
                "optional": {"enhanced_prompt": ("STRING", {"forceInput": True}),
                             "optimize_crf": ("INT", {"default": 0, "min": 0, "max": 51}),
                             "source_bytes": ("INT", {"default": 0, "min": 0, "max": 256 * 1024 * 1024})}}

    RETURN_TYPES = ("VIDEO",)
    RETURN_NAMES = ("video",)
    FUNCTION = "review_video"
    CATEGORY = "Arcshift/Video"

    async def review_video(self, video, unique_id=None, optimize_crf=0, source_bytes=0, enhanced_prompt=None):
        import os
        from pathlib import Path
        import folder_paths
        directory = os.path.abspath(folder_paths.get_temp_directory())
        if os.path.splitdrive(directory)[0].casefold() == "z:":
            raise ValueError("The configured temporary volume is unavailable.")
        for part in [*reversed(Path(directory).parents), Path(directory)]:
            if os.path.lexists(part):
                info = os.lstat(part)
                if os.path.islink(part) or getattr(info, "st_file_attributes", 0) & 0x400:
                    raise ValueError("Linked temporary folders are not supported.")
        os.makedirs(directory, exist_ok=True)
        filename = f"arcshift-review-{uuid.uuid4().hex}.mp4"
        await asyncio.to_thread(_save_video_preview, video, directory, filename, optimize_crf)
        preview = [{"filename": filename, "subfolder": "", "type": "temp", "media_type": "video"}]
        if optimize_crf:
            from comfy_api.latest import InputImpl
            # SaveVideo can remux the reviewed streams without another lossy encode.
            path = Path(directory) / filename
            preview[0].update(source_bytes=source_bytes, optimized_bytes=path.stat().st_size)
            video = InputImpl.VideoFromFile(str(path))
        return await self.review_images(video, unique_id=unique_id, preview_images=preview, enhanced_prompt=enhanced_prompt)


NODE_CLASS_MAPPINGS = {
    "ArcshiftPreviewImage": ArcshiftPreviewImage,
    "ArcshiftImageApproval": ArcshiftImageApproval,
    "ArcshiftVideoApproval": ArcshiftVideoApproval,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftPreviewImage": "Arcshift · Preview Image Without Metadata",
    "ArcshiftImageApproval": "Arcshift · Image Approval",
    "ArcshiftVideoApproval": "Arcshift · Video Approval",
}
