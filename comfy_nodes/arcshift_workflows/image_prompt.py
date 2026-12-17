"""Keep a literal LoRA trigger in the text sent to the image encoder."""

import re


class ArcshiftPromptTrigger:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "prompt": ("STRING", {"multiline": True}),
            "trigger": ("STRING", {}),
        }}

    RETURN_TYPES = ("STRING",)
    FUNCTION = "apply"
    CATEGORY = "Arcshift/Image"

    def apply(self, prompt, trigger):
        trigger = trigger.strip()
        if not trigger:
            return (prompt,)
        # Match a whole phrase, never a substring like "art" inside "portrait".
        phrase = r"\s+".join(re.escape(word) for word in trigger.split())
        match = re.search(rf"(?<!\w){phrase}(?!\w)", prompt, re.IGNORECASE)
        if match:
            return (prompt[:match.start()] + trigger + prompt[match.end():],)
        return (f"{trigger}, {prompt}" if prompt.strip() else trigger,)


NODE_CLASS_MAPPINGS = {"ArcshiftPromptTrigger": ArcshiftPromptTrigger}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftPromptTrigger": "Arcshift · Keep LoRA Trigger"}
