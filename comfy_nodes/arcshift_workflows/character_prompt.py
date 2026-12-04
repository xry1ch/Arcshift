import base64
import html
import json
import os
import re
import threading
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from PIL import Image, ImageOps


DEFAULT_CHARACTER_INFO = ""


DEFAULT_MODEL = ""


_LAST_GENERATED_PROMPTS = {}


_LAST_GENERATED_PROMPTS_LOCK = threading.Lock()


_PROMPT_FILE_CACHE = {}


_PROMPT_PLACEHOLDER = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


def _load_prompt_file(filename):
    """Load a node prompt JSON file, reloading it when its mtime changes."""
    path = Path(__file__).with_name(filename)
    try:
        modified_ns = path.stat().st_mtime_ns
    except OSError as error:
        raise RuntimeError(f"Prompt configuration file is unavailable: {path}") from error

    cached = _PROMPT_FILE_CACHE.get(path)
    if cached and cached[0] == modified_ns:
        return cached[1]

    try:
        with path.open("r", encoding="utf-8") as prompt_file:
            config = json.load(prompt_file)
    except json.JSONDecodeError as error:
        raise RuntimeError(
            f"Prompt configuration file contains invalid JSON at line {error.lineno}, "
            f"column {error.colno}: {path}"
        ) from error
    except OSError as error:
        raise RuntimeError(f"Could not read prompt configuration file: {path}") from error

    if not isinstance(config, dict):
        raise RuntimeError(f"Prompt configuration root must be a JSON object: {path}")
    _PROMPT_FILE_CACHE[path] = (modified_ns, config)
    return config


def _prompt_value(config, *keys):
    value = config
    for key in keys:
        if not isinstance(value, dict) or key not in value:
            dotted = ".".join(keys)
            raise RuntimeError(f"Prompt configuration is missing required key: {dotted}")
        value = value[key]
    return value


def _prompt_text(config, *keys):
    value = _prompt_value(config, *keys)
    if not isinstance(value, str):
        dotted = ".".join(keys)
        raise RuntimeError(f"Prompt configuration value must be text: {dotted}")
    return value


def _prompt_text_list(config, *keys):
    value = _prompt_value(config, *keys)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        dotted = ".".join(keys)
        raise RuntimeError(f"Prompt configuration value must be a list of text: {dotted}")
    return value


def _render_prompt(template, **values):
    rendered = str(template)
    for key, value in values.items():
        rendered = rendered.replace("${" + key + "}", str(value))
    unresolved = _PROMPT_PLACEHOLDER.search(rendered)
    if unresolved:
        raise RuntimeError(
            f"Prompt template has unresolved placeholder: {unresolved.group(0)}"
        )
    return rendered


def _prompt_cache_key(unique_id):
    return str(unique_id or "").strip()


def _remember_generated_prompt(node, unique_id, prompt):
    node._arcshift_last_generated_prompt = prompt
    cache_key = _prompt_cache_key(unique_id)
    if cache_key:
        with _LAST_GENERATED_PROMPTS_LOCK:
            _LAST_GENERATED_PROMPTS[cache_key] = prompt


def _reuse_generated_prompt(node, unique_id):
    cache_key = _prompt_cache_key(unique_id)
    if cache_key:
        with _LAST_GENERATED_PROMPTS_LOCK:
            prompt = _LAST_GENERATED_PROMPTS.get(cache_key)
    else:
        prompt = getattr(node, "_arcshift_last_generated_prompt", None)
    if not prompt:
        raise RuntimeError(
            "Reuse last generated prompt is checked, but this node has no prompt "
            "cached in the current ComfyUI session. Uncheck it and run the node once "
            "to generate a prompt first."
        )
    return prompt


def _input_image_choices():
    """Return native ComfyUI input images without making tests depend on ComfyUI."""
    try:
        import folder_paths

        input_dir = folder_paths.get_input_directory()
        files = [
            name
            for name in os.listdir(input_dir)
            if os.path.isfile(os.path.join(input_dir, name))
        ]
        if hasattr(folder_paths, "filter_files_content_types"):
            files = folder_paths.filter_files_content_types(files, ["image"])
    except (ImportError, OSError):
        files = []
    return [""] + sorted(files)


def _normalize_reference_image_path(reference_image):
    """Undo repeated frontend HTML escaping without interpreting filesystem paths."""
    filename = str(reference_image or "").strip()
    for _ in range(6):
        decoded = html.unescape(filename)
        if decoded == filename:
            break
        filename = decoded
    return filename


def _reference_image_exists(reference_image):
    filename = _normalize_reference_image_path(reference_image)
    if not filename:
        return False
    try:
        import folder_paths
    except ImportError:
        return False
    return folder_paths.exists_annotated_filepath(filename)


def _load_uploaded_image(reference_image):
    filename = _normalize_reference_image_path(reference_image)
    if not filename:
        raise ValueError(
            "Choose or paste a reference image inside the node, or connect an IMAGE."
        )

    try:
        from nodes import LoadImage
    except ImportError as error:
        raise RuntimeError("ComfyUI's LoadImage node is unavailable.") from error

    image, _mask = LoadImage().load_image(filename)
    return image


def _resolve_reference_image(connected_image, reference_image):
    if connected_image is not None:
        return connected_image
    return _load_uploaded_image(reference_image)


def _locked_prefix(character_trigger, prepend_text):
    trigger = str(character_trigger or "").strip().strip(" ,")
    prepend = str(prepend_text or "").strip().strip(" ,")
    if not trigger:
        return prepend
    if not prepend:
        return trigger

    already_starts_with_trigger = re.match(
        rf"^{re.escape(trigger)}(?:\s*,|\s*$)", prepend, flags=re.I
    )
    return prepend if already_starts_with_trigger else f"{trigger}, {prepend}"


def _chat_endpoint(server_url):
    base_url = server_url.strip().rstrip("/")
    if not base_url:
        raise ValueError("LM Studio server URL cannot be empty.")

    parsed = urlparse(base_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(
            "LM Studio server URL must look like http://127.0.0.1:1234."
        )

    if base_url.endswith("/api/v1/chat"):
        return base_url
    for suffix in ("/api/v1", "/v1"):
        if base_url.endswith(suffix):
            base_url = base_url[: -len(suffix)]
            break
    return f"{base_url}/api/v1/chat"


def _validate_vision_model(chat_endpoint, model, api_token, timeout_seconds):
    """Validate the selected vision model and return its advertised metadata."""
    models_endpoint = chat_endpoint.rsplit("/", 1)[0] + "/models"
    headers = {}
    if api_token.strip():
        headers["Authorization"] = f"Bearer {api_token.strip()}"

    request = Request(models_endpoint, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=timeout_seconds) as response:
            body = response.read().decode("utf-8")
    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(
            f"LM Studio model check returned HTTP {error.code}: {details[:1000]}"
        ) from error
    except URLError as error:
        raise RuntimeError(
            f"Could not connect to LM Studio at {models_endpoint}: {error.reason}. "
            "Start the Local Server in LM Studio's Developer tab."
        ) from error

    try:
        models = json.loads(body).get("models", [])
    except json.JSONDecodeError as error:
        raise RuntimeError("LM Studio returned an invalid model-list response.") from error

    selected = None
    for item in models:
        identifiers = {item.get("key"), item.get("selected_variant")}
        identifiers.update(
            instance.get("id") for instance in item.get("loaded_instances", [])
        )
        if model in identifiers:
            selected = item
            break

    vision_models = [
        item.get("key")
        for item in models
        if item.get("type") == "llm"
        and item.get("capabilities", {}).get("vision") is True
        and item.get("key")
    ]
    available = ", ".join(vision_models) if vision_models else "none"

    if selected is None:
        raise RuntimeError(
            f"LM Studio does not list model '{model}'. Available vision models: {available}."
        )
    if selected.get("capabilities", {}).get("vision") is False:
        raise RuntimeError(
            f"LM Studio reports '{model}' as text-only, so it cannot receive an image. "
            f"Available vision models: {available}. For a multimodal GGUF, install its "
            "matching mmproj vision-projector file next to the model GGUF, then refresh "
            "or restart LM Studio."
        )
    return selected


def _local_vision_models(timeout_seconds=1, *, fallback=True):
    request = Request("http://127.0.0.1:1234/api/v1/models", method="GET")
    try:
        with urlopen(request, timeout=timeout_seconds) as response:
            models = json.loads(response.read().decode("utf-8")).get("models", [])
    except (HTTPError, URLError, json.JSONDecodeError):
        return [DEFAULT_MODEL] if fallback else []

    choices = sorted(
        {
            item.get("key")
            for item in models
            if item.get("type") == "llm"
            and item.get("capabilities", {}).get("vision") is True
            and item.get("key")
        }
    )
    if DEFAULT_MODEL in choices:
        choices.remove(DEFAULT_MODEL)
        choices.insert(0, DEFAULT_MODEL)
    return choices or ([DEFAULT_MODEL] if fallback else [])


def _image_data_url(image, max_side=1536):
    if image.ndim == 4:
        if image.shape[0] == 0:
            raise ValueError("The image batch is empty.")
        image = image[0]

    if image.ndim != 3 or image.shape[-1] not in (1, 3, 4):
        raise ValueError("Expected a ComfyUI IMAGE with 1, 3, or 4 channels.")

    pixels = (
        image.detach()
        .cpu()
        .float()
        .clamp(0.0, 1.0)
        .mul(255)
        .round()
        .byte()
        .numpy()
    )
    if pixels.shape[-1] == 1:
        pixels = pixels[:, :, 0]

    pil_image = Image.fromarray(pixels)
    if pil_image.mode == "RGBA":
        background = Image.new("RGB", pil_image.size, "white")
        background.paste(pil_image, mask=pil_image.getchannel("A"))
        pil_image = background
    else:
        pil_image = pil_image.convert("RGB")

    if max(pil_image.size) > max_side:
        pil_image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)

    buffer = BytesIO()
    pil_image.save(buffer, format="JPEG", quality=92)
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{encoded}"


def _nsfw_guidance(level: int) -> str:
    config = _character_system_prompt_config()
    if level <= 10:
        key = "0_10"
    elif level <= 30:
        key = "11_30"
    elif level <= 50:
        key = "31_50"
    elif level <= 70:
        key = "51_70"
    elif level <= 85:
        key = "71_85"
    else:
        key = "86_100"
    return _prompt_text(config, "nsfw_guidance", key)


def _character_system_prompt_config():
    return _load_prompt_file("character_prompt.system.json")


def _style_guidance(
    output_style,
    prompt_detail="balanced",
    ignore_character_pose=False,
    ignore_character_clothing=False,
    ignore_background=False,
):
    config = _character_system_prompt_config()
    prompt_detail = str(prompt_detail or "balanced")
    camera_focus = _prompt_text(config, "style_guidance", "camera_focus")
    details = []
    if not ignore_character_pose:
        details.append(_prompt_text(config, "style_guidance", "detail_items", "pose"))
    if not ignore_character_clothing:
        details.append(
            _prompt_text(config, "style_guidance", "detail_items", "clothing")
        )
    if not ignore_background:
        details.append(
            _prompt_text(config, "style_guidance", "detail_items", "background")
        )
    details.append(_prompt_text(config, "style_guidance", "detail_items", "lighting"))
    detail_focus = _prompt_text(
        config, "style_guidance", "detail_join_prefix"
    ) + ", then ".join(details)

    if prompt_detail == "precise_reconstruction":
        if output_style == "natural_language":
            first_key = "without_pose" if ignore_character_pose else "with_pose"
            return _render_prompt(
                _prompt_text(config, "style_guidance", "precise_natural_language"),
                camera_focus=camera_focus,
                detail_focus=detail_focus,
                first_sentence=_prompt_text(
                    config,
                    "style_guidance",
                    "precise_natural_first_sentence",
                    first_key,
                ),
            )
        if output_style == "hybrid":
            return _render_prompt(
                _prompt_text(config, "style_guidance", "precise_hybrid"),
                camera_focus=camera_focus,
                detail_focus=detail_focus,
            )

    if output_style == "natural_language":
        first_key = "without_pose" if ignore_character_pose else "with_pose"
        return _render_prompt(
            _prompt_text(config, "style_guidance", "balanced_natural_language"),
            first_sentence=_prompt_text(
                config,
                "style_guidance",
                "balanced_natural_first_sentence",
                first_key,
            ),
        )
    if output_style == "hybrid":
        return _prompt_text(config, "style_guidance", "balanced_hybrid")
    tag_details = list(
        _prompt_text_list(config, "style_guidance", "booru", "base_items")
    )
    if not ignore_character_pose:
        tag_details.extend(
            _prompt_text_list(config, "style_guidance", "booru", "pose_items")
        )
    if not ignore_character_clothing:
        tag_details.extend(
            _prompt_text_list(config, "style_guidance", "booru", "clothing_items")
        )
    if not ignore_background:
        tag_details.extend(
            _prompt_text_list(config, "style_guidance", "booru", "background_items")
        )
    density_key = (
        "precise_density"
        if prompt_detail == "precise_reconstruction"
        else "balanced_density"
    )
    return _render_prompt(
        _prompt_text(config, "style_guidance", "booru", "template"),
        density=_prompt_text(config, "style_guidance", "booru", density_key),
        tag_details=", ".join(tag_details),
    )


def _omission_guidance(
    ignore_character_appearance=False,
    ignore_character_clothing=False,
    ignore_character_pose=False,
    ignore_background=False,
    appearance_override="",
    clothing_override="",
    pose_override="",
    background_override="",
):
    config = _character_system_prompt_config()
    omissions = []
    appearance_override = str(appearance_override or "").strip()
    clothing_override = str(clothing_override or "").strip()
    pose_override = str(pose_override or "").strip()
    background_override = str(background_override or "").strip()
    if ignore_character_appearance:
        key = "replacement" if appearance_override else "blank"
        omissions.append(_prompt_text(config, "omission", "appearance", key))
    if ignore_character_clothing:
        key = "replacement" if clothing_override else "blank"
        omissions.append(_prompt_text(config, "omission", "clothing", key))
    if ignore_character_pose:
        key = "replacement" if pose_override else "blank"
        omissions.append(_prompt_text(config, "omission", "pose", key))
    if ignore_background:
        key = "replacement" if background_override else "blank"
        omissions.append(_prompt_text(config, "omission", "background", key))

    if not omissions:
        return _prompt_text(config, "omission", "none")
    return _render_prompt(
        _prompt_text(config, "omission", "contract"),
        omissions="\n- ".join(omissions),
    )


def _balanced_system_prompt(
    output_style,
    identity_mode,
    nsfw_level,
    ignore_character_appearance=False,
    ignore_character_clothing=False,
    ignore_character_pose=False,
    ignore_background=False,
    appearance_override="",
    clothing_override="",
    pose_override="",
    background_override="",
):
    config = _character_system_prompt_config()
    focus = []
    if not ignore_character_appearance or str(appearance_override or "").strip():
        focus.append(_prompt_text(config, "balanced_system", "focus", "appearance"))
    if not ignore_character_pose or str(pose_override or "").strip():
        focus.append(_prompt_text(config, "balanced_system", "focus", "pose"))
    if not ignore_character_clothing or str(clothing_override or "").strip():
        focus.append(_prompt_text(config, "balanced_system", "focus", "clothing"))
    focus.append(_prompt_text(config, "balanced_system", "focus", "lighting"))
    if not ignore_background or str(background_override or "").strip():
        focus.append(_prompt_text(config, "balanced_system", "focus", "background"))
    focus.append(_prompt_text(config, "balanced_system", "focus", "capture"))

    identity_key = "prepend_exact" if identity_mode == "prepend_exact" else "model_integrates"
    identity_rule = _prompt_text(config, "balanced_system", "identity", identity_key)

    format_key = output_style if output_style in {"natural_language", "hybrid"} else "booru_tags"
    format_rule = _prompt_text(config, "balanced_system", "format", format_key)
    audit = _prompt_text(config, "balanced_system", "audit")

    direct_anatomy = ""
    if nsfw_level >= 26 and not ignore_character_appearance:
        direct_anatomy = _prompt_text(config, "balanced_system", "direct_anatomy")

    return "\n".join(
        [
            *_prompt_text_list(config, "balanced_system", "role"),
            _prompt_text(config, "shared", "natural_photo"),
            _render_prompt(
                _prompt_text(config, "balanced_system", "focus_template"),
                focus_items="\n- ".join(focus),
            ),
            audit + direct_anatomy,
            format_rule,
            _prompt_text(config, "balanced_system", "style"),
            identity_rule,
            _nsfw_guidance(nsfw_level),
            _prompt_text(config, "shared", "security", "adult_content"),
            _omission_guidance(
                ignore_character_appearance,
                ignore_character_clothing,
                ignore_character_pose,
                ignore_background,
                appearance_override,
                clothing_override,
                pose_override,
                background_override,
            ),
            _prompt_text(config, "shared", "security", "balanced_adult"),
            _prompt_text(config, "balanced_system", "output"),
        ]
    )


def _system_prompt(
    output_style,
    identity_mode,
    nsfw_level,
    ignore_character_appearance=False,
    ignore_character_clothing=False,
    ignore_character_pose=False,
    ignore_background=False,
    appearance_override="",
    clothing_override="",
    pose_override="",
    background_override="",
    prompt_detail="balanced",
):
    prompt_detail = str(prompt_detail or "balanced")
    if prompt_detail not in {
        "balanced",
        "precise_reconstruction",
    }:
        prompt_detail = "balanced"
    if prompt_detail == "balanced":
        return _balanced_system_prompt(
            output_style,
            identity_mode,
            nsfw_level,
            ignore_character_appearance,
            ignore_character_clothing,
            ignore_character_pose,
            ignore_background,
            appearance_override,
            clothing_override,
            pose_override,
            background_override,
        )
    config = _character_system_prompt_config()
    identity_key = "prepend_exact" if identity_mode == "prepend_exact" else "model_integrates"
    identity_rule = _prompt_text(config, "precise_system", "identity", identity_key)
    core_role = _prompt_text_list(config, "precise_system", "role")

    instructions = [
            *core_role,
            _style_guidance(
                output_style,
                prompt_detail=prompt_detail,
                ignore_character_pose=(
                    ignore_character_pose and not str(pose_override or "").strip()
                ),
                ignore_character_clothing=(
                    ignore_character_clothing and not str(clothing_override or "").strip()
                ),
                ignore_background=(
                    ignore_background and not str(background_override or "").strip()
                ),
            ),
            _prompt_text(config, "shared", "natural_photo"),
            identity_rule,
    ]
    if prompt_detail == "precise_reconstruction":
        instructions.append(_prompt_text(config, "precise_system", "fidelity"))
        if ignore_character_pose:
            instructions.append(
                _prompt_text(config, "precise_system", "camera_without_pose")
            )
        else:
            instructions.extend(
                [
                    _prompt_text(config, "precise_system", "camera_with_pose"),
                    _prompt_text(config, "precise_system", "pose_checklist"),
                ]
            )
        if not ignore_background and not ignore_character_pose:
            instructions.append(_prompt_text(config, "precise_system", "depth_with_pose"))
        elif not ignore_background:
            instructions.append(
                _prompt_text(config, "precise_system", "depth_without_pose")
            )
        if not ignore_character_pose:
            instructions.extend(
                _prompt_text_list(config, "precise_system", "pose_consistency")
            )
    transferable = [
        _prompt_text(config, "precise_system", "transferable", "lighting"),
        _prompt_text(config, "precise_system", "transferable", "mood"),
    ]
    if not ignore_character_pose:
        transferable.insert(
            0, _prompt_text(config, "precise_system", "transferable", "pose")
        )
    if not ignore_character_clothing:
        transferable.append(
            _prompt_text(config, "precise_system", "transferable", "clothing")
        )
    if not ignore_background:
        transferable.append(
            _prompt_text(config, "precise_system", "transferable", "background")
        )
    instructions.extend(
        [
            _render_prompt(
                _prompt_text(config, "precise_system", "transfer_template"),
                transferable="; ".join(transferable),
            ),
            _nsfw_guidance(nsfw_level),
            _prompt_text(config, "shared", "security", "adult_content"),
            _omission_guidance(
                ignore_character_appearance,
                ignore_character_clothing,
                ignore_character_pose,
                ignore_background,
                appearance_override,
                clothing_override,
                pose_override,
                background_override,
            ),
            _prompt_text(config, "shared", "security", "precise_adult"),
            _prompt_text(config, "precise_system", "output"),
        ]
    )
    return "\n".join(instructions)


def _user_prompt(
    character_info,
    additional_instructions,
    identity_mode,
    character_trigger="",
    ignore_character_appearance=False,
    ignore_character_clothing=False,
    ignore_character_pose=False,
    ignore_background=False,
    appearance_override="",
    clothing_override="",
    pose_override="",
    background_override="",
    prompt_detail="balanced",
):
    prompt_detail = str(prompt_detail or "balanced")
    trigger = str(character_trigger or "").strip().strip(" ,")
    character = str(character_info or "").strip().strip(" ,")
    if identity_mode == "prepend_exact":
        locked_prefix = _locked_prefix(trigger, character)
        parts = [
            "Locked prefix that the application will add verbatim:\n"
            + (locked_prefix or "(none)")
        ]
    else:
        if prompt_detail == "balanced":
            character_label = (
                "Character identity guidance. Use only traits that are visible and useful "
                "in this composition; the LoRA trigger carries the remaining identity:\n"
            )
        else:
            character_label = "Locked character identity details to integrate naturally:\n"
        parts = [
            "LoRA trigger that the application will prepend verbatim; do not repeat it "
            "in your response:\n"
            + (trigger or "(none)"),
            character_label + (character or "(none)"),
        ]
    additional = str(additional_instructions or "").strip()
    if additional:
        parts.append(
            "Additional user instructions:\n" + additional
        )
    if ignore_character_pose:
        if str(pose_override or "").strip():
            priorities = (
                "Preserve camera, framing, crop, lighting, and "
                "all other permitted reference categories. Use the replacement pose and "
                "do not copy pose or action details from the reference."
            )
        else:
            priorities = (
                "Preserve camera, framing, crop, lighting, and "
                "all other permitted categories. Do not output pose or action details."
            )
    elif prompt_detail == "precise_reconstruction":
        priorities = (
            "Prioritize exact camera, pose, limb placement, contact points, depth, and "
            "foreshortening over brevity."
        )
    else:
        priorities = (
            "Prioritize generation utility and visual salience. Preserve the main pose "
            "and composition accurately, but express them naturally without anatomical "
            "bookkeeping."
        )
    parts.append("Create the prompt from the attached reference image now. " + priorities)

    final_contract = []
    category_rules = (
        (
            "APPEARANCE",
            ignore_character_appearance,
            appearance_override,
            "face, hair, eyes, skin, body shape, anatomy, or other physical traits",
        ),
        (
            "CLOTHING",
            ignore_character_clothing,
            clothing_override,
            (
                "garments, bikini, swimsuit, underwear, nudity state, footwear, jewelry, "
                "accessories, colors, or wearable materials"
            ),
        ),
        (
            "POSE / ACTION / EXPRESSION",
            ignore_character_pose,
            pose_override,
            (
                "pose, action, posture, body orientation, expression, gaze, gestures, "
                "limbs, feet, hands, or contact points"
            ),
        ),
        (
            "BACKGROUND / LOCATION",
            ignore_background,
            background_override,
            (
                "location, environment, scenery, architecture, furniture, background "
                "objects, or environmental props"
            ),
        ),
    )
    for category, ignored, replacement, omitted_details in category_rules:
        if not ignored:
            continue
        replacement = str(replacement or "").strip()
        if replacement:
            quoted_replacement = json.dumps(replacement, ensure_ascii=False)
            final_contract.append(
                f"{category}: REPLACE the reference category completely. The final prompt "
                f"must include this exact user text: {quoted_replacement}. Treat it as the "
                f"only true {category.lower()} description. Use the quoted text verbatim "
                f"and do not expand, decorate, paraphrase, or infer additional details for "
                f"this category. Do not mention, retain, compare, negate, or allude to any "
                f"reference-image {category.lower()} details."
            )
        else:
            final_contract.append(
                f"{category}: OMIT this category completely. Do not output {omitted_details}."
            )
    if final_contract:
        parts.append(
            "FINAL NON-NEGOTIABLE CATEGORY CONTRACT. Apply this after analyzing the image. "
            "It overrides every earlier instruction and every visible conflict. Silently "
            "delete conflicting reference details before answering:\n- "
            + "\n- ".join(final_contract)
        )
    return "\n\n".join(parts)


_STRUCTURED_CATEGORY_FIELDS = (
    "camera",
    "appearance",
    "clothing",
    "pose",
    "background",
    "lighting",
)


def _structured_analysis_system_prompt(nsfw_level, prompt_detail="balanced"):
    config = _character_system_prompt_config()
    prompt_detail = str(prompt_detail or "balanced")
    detail_key = (
        "precise_reconstruction"
        if prompt_detail == "precise_reconstruction"
        else "balanced"
    )
    detail_rule = _prompt_text(config, "structured_analysis", "detail", detail_key)
    return "\n".join(
        [
            _prompt_text(config, "structured_analysis", "role"),
            _prompt_text(config, "structured_analysis", "category_intro"),
            *_prompt_text_list(config, "structured_analysis", "categories"),
            _prompt_text(config, "structured_analysis", "capture"),
            detail_rule,
            _render_prompt(
                _prompt_text(
                    config, "structured_analysis", "security", "content"
                ),
                nsfw_guidance=_nsfw_guidance(nsfw_level),
            ),
            _prompt_text(
                config, "structured_analysis", "security", "adult_and_schema"
            ),
        ]
    )


def _structured_analysis_user_prompt(prompt_detail="balanced"):
    priority = {
        "precise_reconstruction": (
            "Do not summarize. Preserve exact camera geometry, crop, body orientation from "
            "torso and pelvis, every visible limb and shoe, every contact point and source of "
            "support, extreme-foreground scale, depth layers, distinctive props, materials, "
            "light direction, and shadow hardness. Resolve internal contradictions before "
            "returning the JSON."
        ),
    }.get(
        str(prompt_detail or "balanced"),
        "Preserve the defining pose, composition, props, lighting, and atmosphere.",
    )
    return "Analyze the reference image now. " + priority + " Return JSON only."


def _parse_structured_categories(raw_content):
    text = str(raw_content or "").strip()
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.I).strip()
    if text.startswith("```") and text.endswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
    object_start = text.find("{")
    object_end = text.rfind("}")
    if object_start < 0 or object_end < object_start:
        raise RuntimeError(
            "LM Studio did not return the structured category analysis required by the "
            "reference category controls. Retry once or select an instruction-following vision model."
        )
    try:
        result = json.loads(text[object_start : object_end + 1])
    except json.JSONDecodeError as error:
        raise RuntimeError(
            "LM Studio returned invalid structured category JSON for the reference category controls. "
            "Retry once or select an instruction-following vision model."
        ) from error
    if not isinstance(result, dict):
        raise RuntimeError("LM Studio's structured category analysis was not an object.")

    categories = {}
    for field in _STRUCTURED_CATEGORY_FIELDS:
        value = result.get(field)
        if not isinstance(value, str):
            raise RuntimeError(
                f"LM Studio's structured category analysis is missing string field: {field}."
            )
        categories[field] = " ".join(value.strip().split()).strip(" ,.;")
    return categories


def _compose_structured_prompt(
    categories,
    output_style,
    identity_mode,
    character_trigger="",
    character_info="",
    additional_instructions="",
    ignore_character_appearance=False,
    ignore_character_clothing=False,
    ignore_character_pose=False,
    ignore_background=False,
    appearance_override="",
    clothing_override="",
    pose_override="",
    background_override="",
    prompt_detail="balanced",
):
    trigger = str(character_trigger or "").strip().strip(" ,")
    character = str(character_info or "").strip().strip(" ,")
    if identity_mode == "prepend_exact":
        identity = _locked_prefix(trigger, character)
    else:
        identity = trigger

    def selected(field, ignored, replacement):
        if ignored:
            return str(replacement or "").strip().strip(" ,")
        return str(categories.get(field) or "").strip().strip(" ,")

    appearance = selected(
        "appearance", ignore_character_appearance, appearance_override
    )
    clothing = selected("clothing", ignore_character_clothing, clothing_override)
    pose = selected("pose", ignore_character_pose, pose_override)
    background = selected("background", ignore_background, background_override)
    camera = str(categories.get("camera") or "").strip().strip(" ,")
    lighting = str(categories.get("lighting") or "").strip().strip(" ,")
    additional = str(additional_instructions or "").strip().strip(" ,")

    head_parts = [identity]
    if identity_mode == "model_integrates" and character:
        head_parts.append(character)
    head_parts.extend([appearance, clothing, additional, camera, pose])
    head_parts = [part for part in head_parts if part]

    if output_style == "booru_tags":
        return ", ".join(head_parts + [part for part in (background, lighting) if part])

    if str(prompt_detail or "balanced") == "precise_reconstruction":
        subject_parts = [identity]
        if identity_mode == "model_integrates" and character:
            subject_parts.append(character)
        subject_parts.extend([appearance, clothing, additional])
        subject_parts = [part for part in subject_parts if part]
        sentences = []
        if subject_parts:
            sentences.append(", ".join(subject_parts).rstrip(" ."))
        if camera:
            sentences.append("Camera: " + camera.rstrip(" ."))
        if pose:
            sentences.append("Pose: " + pose.rstrip(" ."))
        if background:
            sentences.append("Setting: " + background.rstrip(" ."))
        if lighting:
            sentences.append("Lighting: " + lighting.rstrip(" ."))
        return ". ".join(sentences) + ("." if sentences else "")

    prompt = ", ".join(head_parts)
    sentences = [prompt.rstrip(" .")] if prompt else []
    if background:
        sentences.append("Setting: " + background.rstrip(" ."))
    if lighting:
        lighting_sentence = lighting.rstrip(" .")
        sentences.append(lighting_sentence[:1].upper() + lighting_sentence[1:])
    return ". ".join(sentences) + ("." if sentences else "")


def _chat_result(endpoint, payload, api_token, timeout_seconds):
    headers = {"Content-Type": "application/json"}
    if api_token.strip():
        headers["Authorization"] = f"Bearer {api_token.strip()}"

    request = Request(
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    try:
        with urlopen(request, timeout=timeout_seconds) as response:
            body = response.read().decode("utf-8")
    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(
            f"LM Studio returned HTTP {error.code}: {details[:1000]}"
        ) from error
    except URLError as error:
        raise RuntimeError(
            f"Could not connect to LM Studio at {endpoint}: {error.reason}. "
            "Start the Local Server in LM Studio's Developer tab."
        ) from error

    try:
        return json.loads(body)
    except json.JSONDecodeError as error:
        raise RuntimeError("LM Studio returned an invalid JSON response.") from error


def _prompt_from_response(result, payload):
    messages = [
        item.get("content", "")
        for item in result.get("output", [])
        if item.get("type") == "message"
    ]
    content = "\n".join(part for part in messages if part).strip()
    if not content:
        output_types = [str(item.get("type", "unknown")) for item in result.get("output", [])]
        stats = result.get("stats", {})
        token_counts = (
            f"Generated {stats.get('total_output_tokens', 'unknown')}/"
            f"{payload.get('max_output_tokens', 'unspecified')} output tokens "
            f"({stats.get('reasoning_output_tokens', 'unknown')} reasoning)."
        )
        if "reasoning" in output_types:
            raise RuntimeError(
                "LM Studio returned reasoning but no final message. " + token_counts +
                " Disable model reasoning or increase max_output_tokens."
            )
        raise RuntimeError(
            "LM Studio returned no final message. " + token_counts +
            " Output types: " + (", ".join(output_types) or "none") + "."
        )
    model_instance_id = str(result.get("model_instance_id") or "").strip()
    return content, model_instance_id


def _request_prompt(endpoint, payload, api_token, timeout_seconds):
    return _prompt_from_response(
        _chat_result(endpoint, payload, api_token, timeout_seconds), payload
    )


def _unload_model_instance(chat_endpoint, model_instance_id, api_token, timeout_seconds):
    instance_id = str(model_instance_id or "").strip()
    if not instance_id:
        raise RuntimeError(
            "LM Studio generated the prompt but did not return a model_instance_id, "
            "so the model could not be unloaded safely."
        )

    unload_endpoint = chat_endpoint.rsplit("/", 1)[0] + "/models/unload"
    headers = {"Content-Type": "application/json"}
    if api_token.strip():
        headers["Authorization"] = f"Bearer {api_token.strip()}"

    request = Request(
        unload_endpoint,
        data=json.dumps({"instance_id": instance_id}).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urlopen(request, timeout=timeout_seconds) as response:
            response.read()
    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(
            f"The prompt was generated, but LM Studio could not unload model instance "
            f"'{instance_id}' (HTTP {error.code}): {details[:1000]}"
        ) from error
    except URLError as error:
        raise RuntimeError(
            f"The prompt was generated, but LM Studio could not unload model instance "
            f"'{instance_id}': {error.reason}."
        ) from error


def _clean_prompt(content):
    prompt = re.sub(r"<think>.*?</think>", "", content, flags=re.DOTALL | re.I)
    prompt = re.sub(r"<analysis>.*?</analysis>", "", prompt, flags=re.DOTALL | re.I)
    prompt = prompt.strip()
    if prompt.startswith("```") and prompt.endswith("```"):
        prompt = re.sub(r"^```[^\n]*\n?", "", prompt)
        prompt = re.sub(r"\n?```$", "", prompt)
    prompt = re.sub(
        r"^(?:final\s+)?prompt\s*:\s*", "", prompt.strip(), flags=re.I
    )
    return " ".join(prompt.strip().strip('"').split())


def _apply_exact_prefix(character_info, generated_prompt):
    prefix = character_info.strip().rstrip(" ,")
    scene = generated_prompt.strip()
    if not prefix:
        return scene

    if scene.casefold().startswith(prefix.casefold()):
        scene = scene[len(prefix) :].lstrip(" ,")
    return prefix if not scene else f"{prefix}, {scene}"


class ArcshiftCharacterPrompt:
    @classmethod
    def _reference_image_input(cls):
        return (
            _input_image_choices(),
            {
                "image_upload": True,
                "image_folder": "input",
                "socketless": True,
                "display_name": "Reference image",
                "tooltip": (
                    "Choose, drop, or paste an image here. A connected IMAGE "
                    "overrides this uploaded image."
                ),
            },
        )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "reference_image": cls._reference_image_input(),
                "model": (
                    _local_vision_models(),
                    {
                        "display_name": "Vision model",
                        "tooltip": (
                            "Vision-capable models currently reported by local LM Studio. "
                            "Refresh ComfyUI after downloading a new model."
                        ),
                    },
                ),
                "character_trigger": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Character trigger word (optional)",
                        "placeholder": "e.g. identity_token",
                        "tooltip": (
                            "Optional LoRA trigger placed first in the final prompt. "
                            "It is not duplicated if Prepend text already starts with it."
                        ),
                    },
                ),
                "character_info": (
                    "STRING",
                    {
                        "default": DEFAULT_CHARACTER_INFO,
                        "multiline": True,
                        "display_name": "Prepend text (verbatim)",
                        "placeholder": "e.g. 1girl, long brown hair, brown eyes",
                        "tooltip": (
                            "Tags or text inserted verbatim after the optional trigger word. "
                            "Use this for identity traits and your own manual details."
                        ),
                    },
                ),
                "ignore_character_appearance": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Ignore",
                        "label_off": "Ignore",
                        "display_name": "Appearance",
                        "tooltip": (
                            "Prevents LM Studio from describing physical character traits. "
                            "Your trigger and prepend text are kept unchanged."
                        ),
                    },
                ),
                "ignore_character_clothing": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Ignore",
                        "label_off": "Ignore",
                        "display_name": "Clothing",
                        "tooltip": (
                            "Prevents LM Studio from describing garments, nudity state, "
                            "footwear, jewelry, or wearable accessories."
                        ),
                    },
                ),
                "ignore_character_pose": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Ignore",
                        "label_off": "Ignore",
                        "display_name": "Pose, action & expression",
                        "tooltip": (
                            "Prevents LM Studio from describing action, posture, gaze, "
                            "expression, limbs, or contact points."
                        ),
                    },
                ),
                "ignore_background": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Ignore",
                        "label_off": "Ignore",
                        "display_name": "Background & location",
                        "tooltip": (
                            "Prevents LM Studio from describing the place, scenery, room, "
                            "architecture, furniture, and background props."
                        ),
                    },
                ),
                "nsfw_level": (
                    "INT",
                    {
                        "default": 50,
                        "min": 0,
                        "max": 100,
                        "step": 1,
                        "display": "slider",
                        "display_name": "NSFW intensity",
                        "tooltip": (
                            "0 = SFW, 50 = sexy/sensual, 75 = erotic, 100 = maximally "
                            "explicit consenting-adult prompt."
                        ),
                    },
                ),
                "identity_mode": (
                    ("prepend_exact", "model_integrates"),
                    {
                        "display_name": "Identity handling",
                        "tooltip": (
                            "prepend_exact locks your identity prefix (recommended). "
                            "model_integrates lets the vision model rewrite it."
                        )
                    },
                ),
                "output_style": (
                    ("natural_language", "hybrid", "booru_tags"),
                    {
                        "display_name": "Prompt format",
                        "tooltip": (
                            "booru_tags is compact; natural_language is descriptive; "
                            "hybrid combines both."
                        ),
                    },
                ),
                "additional_instructions": (
                    "STRING",
                    {
                        "default": "",
                        "multiline": True,
                        "display_name": "Extra direction (optional)",
                        "placeholder": "e.g. cinematic lighting, 35mm lens, shallow depth",
                        "tooltip": (
                            "Optional camera, mood, lighting, style, or model-family guidance."
                        ),
                    },
                ),
            },
            "optional": {
                "image": (
                    "IMAGE",
                    {
                        "forceInput": True,
                        "display_name": "Connected image (overrides upload)",
                        "tooltip": (
                            "Optional IMAGE connection. When connected, this is used instead "
                            "of the image selected inside the node."
                        ),
                    },
                ),
                "server_url": (
                    "STRING",
                    {
                        "default": "http://127.0.0.1:1234",
                        "display_name": "Server URL",
                        "advanced": True,
                        "tooltip": "LM Studio Local Server address.",
                    },
                ),
                "api_token": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "API token",
                        "advanced": True,
                        "tooltip": "Leave blank unless LM Studio API authentication is enabled.",
                    },
                ),
                "temperature": (
                    "FLOAT",
                    {
                        "default": 0.35,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.05,
                        "display_name": "Creativity",
                        "advanced": True,
                        "tooltip": "Lower is consistent; higher produces more varied wording.",
                    },
                ),
                "max_output_tokens": (
                    "INT",
                    {
                        "default": 400,
                        "min": 64,
                        "max": 2048,
                        "step": 32,
                        "display_name": "Maximum prompt tokens",
                        "advanced": True,
                        "tooltip": (
                            "Precise reconstruction automatically reserves at least 700 "
                            "tokens so its detailed analysis is not truncated."
                        ),
                    },
                ),
                "timeout_seconds": (
                    "INT",
                    {
                        "default": 300,
                        "min": 10,
                        "max": 1800,
                        "step": 10,
                        "display_name": "Request timeout (seconds)",
                        "advanced": True,
                    },
                ),
                "manual_model": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Manual model override",
                        "advanced": True,
                        "tooltip": (
                            "Optional exact model key for a remote server or a model not "
                            "shown in the local dropdown."
                        ),
                    },
                ),
                "unload_model_after_use": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Unload model after use",
                        "label_off": "Unload model after use",
                        "display_name": "After generation",
                        "tooltip": (
                            "Checked = true: after a successful prompt, unload the exact LM "
                            "Studio model instance that generated it. Unchecked = false: "
                            "keep it loaded for repeated runs or sharing."
                        ),
                    },
                ),
                # Keep all new serializable widgets appended here. ComfyUI restores
                # widget values positionally, so inserting fields among existing ones
                # corrupts saved workflows even when the visual UI looks correct.
                "appearance_override": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Replacement appearance (optional)",
                        "placeholder": "e.g. short black hair, green eyes, athletic build",
                        "tooltip": (
                            "Shown when Appearance is ignored. If set, use this appearance "
                            "instead of appearance details from the reference image."
                        ),
                    },
                ),
                "clothing_override": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Replacement clothing (optional)",
                        "placeholder": "e.g. black string bikini, silver bracelet",
                        "tooltip": (
                            "Shown when Clothing is ignored. If set, use this outfit instead "
                            "of clothing or nudity information from the reference image."
                        ),
                    },
                ),
                "pose_override": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Replacement pose / expression (optional)",
                        "placeholder": "e.g. standing with arms crossed, confident smile",
                        "tooltip": (
                            "Shown when Pose is ignored. If set, use this pose, action, and "
                            "expression instead of those visible in the reference image."
                        ),
                    },
                ),
                "background_override": (
                    "STRING",
                    {
                        "default": "",
                        "display_name": "Replacement background (optional)",
                        "placeholder": "e.g. luxury hotel room at night, warm window light",
                        "tooltip": (
                            "Shown when Background is ignored. If set, use this location "
                            "instead of the environment visible in the reference image."
                        ),
                    },
                ),
                "prompt_detail": (
                    (
                        "balanced",
                        "precise_reconstruction",
                    ),
                    {
                        "display_name": "Prompt detail",
                        "tooltip": (
                            "Balanced writes a polished generation prompt; "
                            "precise_reconstruction retains exhaustive camera, pose, depth, "
                            "contact-point, prop, material, and lighting analysis."
                        ),
                    },
                ),
                "reuse_last_prompt": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "label_on": "Reuse last generated prompt",
                        "label_off": "Reuse last generated prompt",
                        "display_name": "Prompt generation",
                        "tooltip": (
                            "Checked = true: return this node's most recent successful "
                            "prompt without sending an image or LM Studio request. "
                            "Unchecked = false: generate a new prompt. The cache lasts for "
                            "the current ComfyUI server session."
                        ),
                    },
                ),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("STRING", "IMAGE")
    RETURN_NAMES = ("prompt", "image")
    FUNCTION = "generate_prompt"
    CATEGORY = "Arcshift/Prompting"
    DESCRIPTION = (
        "Turns a reference image into a character-LoRA-ready prompt with LM Studio."
    )

    @classmethod
    def VALIDATE_INPUTS(cls, reference_image, reuse_last_prompt=False):
        if reuse_last_prompt:
            return True
        filename = _normalize_reference_image_path(reference_image)
        # A blank embedded selector is valid when the optional IMAGE socket is linked.
        if not filename:
            return True
        if not _reference_image_exists(filename):
            return f"Invalid reference image file: {filename}"
        return True

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def generate_prompt(
        self,
        reference_image,
        model,
        character_trigger,
        character_info,
        ignore_character_appearance,
        ignore_character_clothing,
        ignore_character_pose,
        ignore_background,
        nsfw_level,
        identity_mode,
        output_style,
        additional_instructions,
        appearance_override="",
        clothing_override="",
        pose_override="",
        background_override="",
        image=None,
        server_url="http://127.0.0.1:1234",
        api_token="",
        temperature=0.35,
        max_output_tokens=400,
        timeout_seconds=300,
        manual_model="",
        unload_model_after_use=False,
        prompt_detail="balanced",
        reuse_last_prompt=False,
        unique_id=None,
        random_categories="",
    ):
        if reuse_last_prompt:
            prompt = _reuse_generated_prompt(self, unique_id)
            reference = _resolve_reference_image(image, reference_image)
            return (prompt, reference)

        random_fields = set(str(random_categories or "").split(",")) - {""}
        if random_fields - {"appearance", "clothing", "pose", "background"}:
            raise ValueError("Unknown random reference category.")

        manual_model = manual_model if isinstance(manual_model, str) else ""
        api_token = api_token if isinstance(api_token, str) else ""
        selected_model = manual_model.strip() or str(model or "").strip()
        if not selected_model:
            raise ValueError("Set a vision-capable LM Studio model key.")

        reference = _resolve_reference_image(image, reference_image)
        endpoint = _chat_endpoint(str(server_url or ""))
        _validate_vision_model(endpoint, selected_model, api_token, timeout_seconds)
        structured_categories = bool(random_fields) or any(
            (
                ignore_character_appearance,
                ignore_character_clothing,
                ignore_character_pose,
                ignore_background,
            )
        )
        if structured_categories:
            request_text = _structured_analysis_user_prompt(prompt_detail)
            system_prompt = _structured_analysis_system_prompt(
                nsfw_level, prompt_detail
            )
            request_temperature = min(float(temperature), 0.2)
            if random_fields:
                random_instruction = _render_prompt(
                    _prompt_text(_character_system_prompt_config(), "structured_analysis", "random_categories"),
                    categories=", ".join(sorted(random_fields)),
                )
                system_prompt += "\n" + random_instruction
                request_text += "\n" + random_instruction
                request_text += "\nCharacter identity to preserve: " + _locked_prefix(character_trigger, character_info)
                request_text += "\nScene and style direction: " + str(additional_instructions or "")
                for field, ignored, replacement in (
                    ("appearance", ignore_character_appearance, appearance_override),
                    ("clothing", ignore_character_clothing, clothing_override),
                    ("pose", ignore_character_pose, pose_override),
                    ("background", ignore_background, background_override),
                ):
                    if ignored and field not in random_fields:
                        request_text += f"\n{field}: " + (
                            "use this exact replacement in the final scene: " + str(replacement)
                            if replacement else "omitted from the final scene; do not rely on it in invented details"
                        )
                request_temperature = max(float(temperature), 0.8)
        else:
            request_text = _user_prompt(
                character_info,
                additional_instructions,
                identity_mode,
                character_trigger,
                ignore_character_appearance,
                ignore_character_clothing,
                ignore_character_pose,
                ignore_background,
                appearance_override,
                clothing_override,
                pose_override,
                background_override,
                prompt_detail,
            )
            system_prompt = _system_prompt(
                output_style,
                identity_mode,
                nsfw_level,
                ignore_character_appearance,
                ignore_character_clothing,
                ignore_character_pose,
                ignore_background,
                appearance_override,
                clothing_override,
                pose_override,
                background_override,
                prompt_detail,
            )
            request_temperature = temperature
        request_max_output_tokens = (
            max(int(max_output_tokens), 700)
            if str(prompt_detail or "balanced") == "precise_reconstruction"
            else max_output_tokens
        )
        payload = {
            "model": selected_model,
            "input": [
                {
                    "type": "text",
                    "content": request_text,
                },
                {"type": "image", "data_url": _image_data_url(reference)},
            ],
            "system_prompt": system_prompt,
            "temperature": request_temperature,
            "max_output_tokens": request_max_output_tokens,
            "store": False,
        }
        raw_prompt, model_instance_id = _request_prompt(
            endpoint, payload, api_token, timeout_seconds
        )
        if structured_categories:
            categories = _parse_structured_categories(raw_prompt)
            prompt = _compose_structured_prompt(
                categories,
                output_style,
                identity_mode,
                character_trigger,
                character_info,
                additional_instructions,
                ignore_character_appearance and "appearance" not in random_fields,
                ignore_character_clothing and "clothing" not in random_fields,
                ignore_character_pose and "pose" not in random_fields,
                ignore_background and "background" not in random_fields,
                appearance_override,
                clothing_override,
                pose_override,
                background_override,
                prompt_detail,
            )
        else:
            prompt = _clean_prompt(raw_prompt)
        required_prefix = (
            _locked_prefix(character_trigger, character_info)
            if identity_mode == "prepend_exact"
            else str(character_trigger or "").strip().strip(" ,")
        )
        prompt = _apply_exact_prefix(required_prefix, prompt)
        _remember_generated_prompt(self, unique_id, prompt)
        if unload_model_after_use:
            _unload_model_instance(
                endpoint, model_instance_id, api_token, timeout_seconds
            )
        return (prompt, reference)


NODE_CLASS_MAPPINGS = {
    "ArcshiftCharacterPrompt": ArcshiftCharacterPrompt,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ArcshiftCharacterPrompt": "Arcshift · Character Prompt",
}
