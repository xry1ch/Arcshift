"""The first-party ComfyUI nodes used by Arcshift workflows."""

import logging
from importlib import import_module

import nodes

_NODE_MODULES = (
    ("video_edit", ("ArcshiftEditVideo", "ArcshiftEditTracks", "ArcshiftEditTracker", "ArcshiftEditMask", "ArcshiftEditDescribe",
                    "ArcshiftH3EditMasks", "ArcshiftH3EditSegment", "ArcshiftH3EditComposite")),
    ("soundtrack", ("ArcshiftLastVideoFrame", "ArcshiftEnhanceVideoAudio", "ArcshiftSaveEnhancedAudio")),
    ("image_approval", ("ArcshiftImageApproval", "ArcshiftVideoApproval", "ArcshiftPreviewImage")),
    ("image_prompt", ("ArcshiftPromptTrigger",)),
    ("save_image_minimal", ("ArcshiftSaveImageMinimal",)),
    ("amateur_photo_finish", ("ArcshiftPhotoFinish",)),
    ("low_quality_video", ("ArcshiftLowQualityVideo",)),
    ("video_effects", ("ArcshiftVideoEffects", "ArcshiftImageWatermark")),
    ("post_processing", ("ArcshiftImageProcessing", "ArcshiftLowQualityImage")),
    ("character_prompt", ("ArcshiftCharacterPrompt",)),
    ("h3_sequence", ("ArcshiftH3RenderSequence",)),
    ("h3_continuation", ("ArcshiftH3ContinueAV", "ArcshiftH3SaveAVState", "ArcshiftH3ImportClip", "ArcshiftH3MaskedContext", "ArcshiftH3VideoReference", "ArcshiftH3Identity",
                         "ArcshiftH3LoadAVState", "ArcshiftH3TrimContinuation", "ArcshiftH3TakeTiming",
                         "ArcshiftH3DialoguePreview", "ArcshiftH3RifeTiming", "ArcshiftH3UnloadTextEncoder", "ArcshiftH3UnloadModel",
                         "ArcshiftH3SamplingHeadroom", "ArcshiftH3EncoderHeadroom")),
)

_LM_STUDIO_ALIASES = {
    "ArcshiftImageApproval": "LMStudioImageApproval",
    "ArcshiftVideoApproval": "LMStudioVideoApproval",
    "ArcshiftSaveImageMinimal": "LMStudioSaveImageMinimal",
    "ArcshiftPhotoFinish": "LMStudioAmateurPhotoFinish",
    "ArcshiftLowQualityVideo": "LMStudioLowQualityVideo",
    "ArcshiftImageProcessing": "LMStudioImageProcessing",
    "ArcshiftLowQualityImage": "LMStudioLowQualityImage",
    "ArcshiftCharacterPrompt": "LMStudioCharacterPrompt",
    "ArcshiftH3ContinueAV": "LMStudioH3ContinueAV",
    "ArcshiftH3SaveAVState": "LMStudioH3SaveAVState",
    "ArcshiftH3LoadAVState": "LMStudioH3LoadAVState",
    "ArcshiftH3TrimContinuation": "LMStudioH3TrimContinuation",
}

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

try:
    from .model_library import NODE_CLASS_MAPPINGS as model_loaders
    NODE_CLASS_MAPPINGS.update(model_loaders)
except ImportError as error:
    logging.warning("Arcshift model discovery unavailable: %s", error)


def _register_missing(module_name, classes):
    aliases = {name: canonical for canonical in classes for name in (
        canonical, "Framefield" + canonical.removeprefix("Arcshift"), _LM_STUDIO_ALIASES.get(canonical),
    ) if name}
    missing = [name for name in aliases if name not in nodes.NODE_CLASS_MAPPINGS]
    if not missing:
        return
    try:
        module = import_module("." + module_name, __name__)
        available = getattr(module, "NODE_CLASS_MAPPINGS", {})
        labels = getattr(module, "NODE_DISPLAY_NAME_MAPPINGS", {})
        for name in missing:
            canonical = aliases[name]
            if canonical in available:
                node = available[canonical]
                if name != canonical:
                    node = type(name, (node,), {"DEPRECATED": True, "__module__": node.__module__})
                NODE_CLASS_MAPPINGS[name] = node
                NODE_DISPLAY_NAME_MAPPINGS[name] = labels.get(canonical, canonical)
    except ImportError as error:
        logging.warning("Arcshift could not load %s: %s", ", ".join(missing), error)


for _module_name, _classes in _NODE_MODULES:
    _register_missing(_module_name, _classes)
