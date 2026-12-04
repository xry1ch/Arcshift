from nodes import NODE_CLASS_MAPPINGS as registered_nodes, SaveImage


class ArcshiftSaveImageWithoutMetadata(SaveImage):
    CATEGORY = "Arcshift/Image"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": super().INPUT_TYPES()["required"]}

    def save_images(self, images, filename_prefix="ComfyUI"):
        pixels = images[..., 0] if images.shape[-1] == 1 else images
        result = super().save_images(pixels, filename_prefix)
        result["result"] = (images,)
        return result


NODE_CLASS_MAPPINGS = {"ArcshiftSaveImageWithoutMetadata": ArcshiftSaveImageWithoutMetadata}
NODE_DISPLAY_NAME_MAPPINGS = {"ArcshiftSaveImageWithoutMetadata": "Arcshift · Save Image Without Metadata"}
if "FramefieldSaveImageWithoutMetadata" not in registered_nodes:
    class FramefieldSaveImageWithoutMetadata(ArcshiftSaveImageWithoutMetadata):
        DEPRECATED = True

    NODE_CLASS_MAPPINGS["FramefieldSaveImageWithoutMetadata"] = FramefieldSaveImageWithoutMetadata
    NODE_DISPLAY_NAME_MAPPINGS["FramefieldSaveImageWithoutMetadata"] = NODE_DISPLAY_NAME_MAPPINGS["ArcshiftSaveImageWithoutMetadata"]

try:
    from comfy_extras.nodes_video import SaveVideo
except ImportError:
    pass
else:
    class ArcshiftSaveVideoWithoutMetadata(SaveVideo):
        @classmethod
        def define_schema(cls):
            schema = super().define_schema()
            schema.node_id = "ArcshiftSaveVideoWithoutMetadata"
            schema.display_name = "Arcshift · Save Video Without Metadata"
            schema.category = "Arcshift/Video"
            return schema

        @classmethod
        def execute(cls, video, filename_prefix, format, codec=None):
            # ComfyUI gives each execution its own hidden input context.
            cls.hidden.prompt = None
            cls.hidden.extra_pnginfo = None
            return super().execute(video, filename_prefix, format, codec)

    NODE_CLASS_MAPPINGS["ArcshiftSaveVideoWithoutMetadata"] = ArcshiftSaveVideoWithoutMetadata
    if "FramefieldSaveVideoWithoutMetadata" not in registered_nodes:
        class FramefieldSaveVideoWithoutMetadata(ArcshiftSaveVideoWithoutMetadata):
            @classmethod
            def define_schema(cls):
                schema = super().define_schema()
                schema.node_id = "FramefieldSaveVideoWithoutMetadata"
                schema.is_deprecated = True
                return schema

        NODE_CLASS_MAPPINGS["FramefieldSaveVideoWithoutMetadata"] = FramefieldSaveVideoWithoutMetadata
