# Arcshift guide

[Back to the README](../README.md)

## Setup

Arcshift is a Windows workspace for generating, editing and reviewing images and video with local ComfyUI. Choose a task in the top tabs. In **Image Generation**, the workflow selector beside the title offers **Krea 2** and **MiniMax H3 Image**. In **Image Edit**, it offers **Klein 9B** and **MiniMax H3 Image**. Each task remembers its last workflow. Each workflow keeps its own prompt and settings, and a fresh draft inherits the visible prompt when you switch within a task. The desktop workspace starts with the prompt or the Post Processing input, followed by settings, preview and queue. Each settings tab opens its own panel. **Widen prompt** gives the editor more width while keeping the preview in place. Press **Escape** while editing to restore the original width. Arcshift requires Node.js 22.4 or later. Generation requires a local ComfyUI instance with the models and nodes for the selected workflow.

1. Run **Start Arcshift.bat**, or **Start Arcshift.vbs** for no console flash. Arcshift opens at <http://127.0.0.1:3001> as soon as its server is ready. On a standalone installation, **Welcome to Arcshift** looks for ComfyUI Portable in common locations. Pick a detected folder or enter the full folder path, then click **Save and start**. Arcshift remembers the folder in `User/comfy-installation.json` for the next launch. To install ComfyUI first, open the [ComfyUI Portable guide](https://docs.comfy.org/installation/comfyui_portable_windows).

   Arcshift also recognizes the existing Portable installation when its launcher is above the Arcshift folder. With a known installation, both services start together and the startup cover shows connection progress until the workspace is ready. Keep the Arcshift `User/` folder to use your current settings, presets and drafts from any browser. The launcher reuses running services. After an update it can replace an outdated Arcshift server while ComfyUI and its queue keep running.
2. Review the **System check**, then set up **Image generation**, **Image edit** and **Video generation**. Turn on a workflow to select its files and adjust your selection with the individual checkboxes. Krea 2 offers Kroma Turbo OPD and the official Krea 2 Turbo FP8 scaled checkpoint. Klein 9B includes the official FLUX.2 Klein 9B FP8 checkpoint, its text encoder and VAE. MiniMax H3 Image shares its files across the two image steps. MiniMax H3 Video includes the FL2VA checkpoint and the video and audio VAEs. It reuses the Qwen3-VL encoder from MiniMax H3 Image. **Files and sources** shows sizes, dates and source links. **Locate files** rescans ComfyUI's model folders after you add files. Arcshift saves each confirmed step in `User/onboarding.json` and resumes at the first pending step on the next launch.
   Each workflow lists the ComfyUI nodes it uses. **Install nodes** adds the missing packages from fixed Comfy Registry releases in the selected Windows Portable installation. After queued work finishes, **Restart and check** reloads ComfyUI and resumes the same setup step. Arcshift verifies that ComfyUI loaded each node before marking it ready. Features such as RefMod and Upscale show their own setup action in the workspace.
3. **LoRA folders** uses the full ComfyUI LoRA catalog by default. Turn off the global search to choose a top-level folder under `models/loras` for each model. A selection such as `Krea/` includes all its subfolders. You can also enter a relative folder path. An empty field uses the full catalog. This only filters the pickers, so saved LoRAs and characters remain usable.
4. **Inputs & outputs** shows the input and output roots configured for ComfyUI Portable. Keep the defaults or select a workspace under **Customize by tab** to set relative input or output subfolders and an output filename prefix. Blank fields inherit the workflow defaults. The separate **Image 2 Image gallery** can use any existing folder inside the configured input. Leave it blank to keep an existing `input/pasted` library.
5. In **Theme**, preview **Midnight**, **Light**, or **Retrowave**. Midnight starts selected. **Open workspace** saves the selected theme for your next visit.
6. Enter a prompt, adjust the settings, and click **Generate image**. The action becomes **Add to queue** while Arcshift has active jobs.
7. **Approve and save** resumes the bundled `ArcshiftImageApproval` node and saves through `ArcshiftSaveImageMinimal`. **Discard** stops the workflow before the final save. Review previews omit embedded workflow and source metadata. The final save follows the output metadata setting.

To preview the first-run onboarding on Windows, run `node start.mjs --preview-onboarding --open`. Arcshift opens at a separate browser address and starts the ComfyUI Portable installation you choose in a dedicated local process. Hardware, installed models, LoRA folders and storage paths come from that installation. The preview keeps setup choices in the session and uses temporary ComfyUI runtime folders. **Download selected** installs the missing files you choose into the selected ComfyUI models folder. Node installation is simulated in this preview. Press **Ctrl+C** in the preview terminal to stop the preview and its ComfyUI process.

The official FLUX.2 Klein 9B checkpoint requires accepting its terms on Hugging Face. Launch Arcshift with an authorized read token in the `HF_TOKEN` environment variable to download it from the app. Existing local copies are detected without a token.

If a workspace is missing required models, **Set up models** opens its missing files, source links and ComfyUI folders. Install the files and use **Check again** to unlock the workspace. Model availability comes from ComfyUI, so a workflow can use compatible files that were installed outside onboarding.

[![Arcshift setup with model choices, per-file checkboxes and source links](media/onboarding.webp)](media/onboarding.webp)

*The model selection step in the setup preview.*

## Queue and review

**Recent saves** keeps the last eight saved image jobs in your Arcshift profile. Click a thumbnail to open the saved output. **Reuse settings** opens the original workspace and fixes the seed to the value used. **Simplify queue** in General hides recent saves. **Remember prompts and inputs** controls whether the saved settings include prompt text.

Turn on **Auto approve** in the queue header to save new image jobs automatically across all workspaces. The switch starts off and remembers your preference. Jobs keep the setting they were queued with. Arcshift processes automatic approvals while its server is running, and videos still use manual review.

**Animate** copies the review preview and its submitted prompt to an I2VA draft, then closes the image review. It keeps the first frame in `User/drafts/` without saving it to ComfyUI Output. Click **Generate video** when the draft is ready.

**Send to** copies a preview under review or a saved result into the destination's source slot. **Image Edit** opens the last editing workflow you selected. Images and videos can also go to Post Processing. Review and queue decisions stay available in the shared preview after opening the draft.

Settings, queue entries, and the selected job are stored in `User/`; pending approvals resume after reloading. Restarting ComfyUI or clearing its history may remove a job.

The **Sound** switch beside Preview plays a short chime once when a generated image is ready for approval. It starts off and remembers one preference across all panels. Saving, discarding and automatic mask preparation stay silent. The browser requires an interaction after reloading before it can play audio.

The generation timer beside **Preview** works across the generation and post-processing workspaces. It starts when ComfyUI begins executing the job and stops when the result enters manual review, excluding queue time, approval and final saving. The duration stays with its job when switching selections or reloading during review. Timing is available for jobs started while this Arcshift version is connected to ComfyUI.

`node test/timing-browser.mjs` checks the shared timer across all five panels, including queue exclusion, selection changes, review reloads, saving and narrow layouts. It uses the same Playwright setup as the other browser checks below.

The preview keeps a fixed frame for landscape and portrait images. In **Image Edit**, **Compare** starts on and reveals the submitted source with a draggable divider. Click the image to open the large viewer, which keeps the same divider position. Scroll to zoom and drag to pan, or use the zoom buttons and **Fit**. Click outside the image or press Escape to close. Use +/− to zoom, arrow keys to pan, and 0 to fit. Focus the divider to adjust the comparison with the arrow keys.

## Workspaces

[See the supported workspaces and models](../README.md#workspaces).

## Workflow settings and presets

**Settings** groups sampling, canvas, seed, and Photo Finish. Use the chevron beside a heading to fold its controls while keeping their settings active. **Advanced** contains the base model, text encoder, VAE, and conditioning options. Open **Enhance** in Image Generation or Image Edit to choose an LM Studio model and set temperature. Klein 9B includes three system prompt presets. You can create, edit, rename, and delete your own Enhance presets. Enable the LM Studio Local Server to list installed models.

**Photo Finish** is optional in the image workflows. Choose Workflow default, Soft daylight, Warm snapshot, or Low-light phone, or save your own finish settings. The same presets are available in Post Processing. Applying one changes the look and keeps the current seed preference.

Krea 2 keeps its original sampling settings and conditioning. LoRA stacks start empty. Reset workflow settings clears the active stack and restores the models selected during setup. Face Detailer remains bypassed. **Generate image** adds another job with the current settings, even while a previous job is running. The **Queue** lists each job and its status; select a row to review its result or use its right-hand **Cancel** button. ComfyUI runs jobs sequentially and waits for each image's approval before continuing.

The LoRA preset selector saves named combinations, including the list order, enabled switches, model strengths, and separate CLIP strengths. **Save** creates a preset or updates an existing name. An asterisk marks unsaved changes. The trash button deletes the selected preset and keeps the current LoRA configuration.

Arcshift keeps custom LoRA, Character, Enhance, and Photo Finish presets in `User/presets.json`. Workflow settings, selected LoRAs, queue and interface preferences are saved in `User/workspace.json`. Arcshift starts with its shipped defaults when `User/` is empty. Git ignores the entire `User/` directory.

Click a LoRA name to replace it from the available catalog. Replacement keeps its position, enabled state, model strength, and separate CLIP strength.

## Image Edit

**Image Edit** accepts a source image by choosing a file, dropping it on the image slot, or using **Paste** beside the source heading. Klein and H3 share the original source and remember their references separately. In Klein, **Processing size** keeps the image's orientation and reduces it only when needed: Original, 2 MP, 1 MP, or 0.5 MP. Dimensions are rounded down to Klein's 16-pixel grid; the working image is also the output size. Original is limited to 16 MP. A second **Reference image** is optional and is capped at 1 MP. Describe the intended transfer in the prompt, for example, “Use the jacket from image 2 on the person in image 1.” Each queued edit captures its own images, mask and settings.

Editing uses Klein's native reference conditioning, the original Flux2 scheduler. Base models are limited to `KLEIN 9b/`, and LoRAs to `Klein/`. Settings and named LoRA presets are separate from Image Generation. Advanced contains the base model, encoder, VAE, CFG, and automatic mask model. The Enhance tab starts with edit-focused prompts.

Source and reference inputs accept browser-supported image formats and HEIC/HEIF. HEIC decoding falls back to the bundled local decoder and converts to PNG in browser memory; no photo is sent to a conversion service. Files with missing MIME metadata are decoded by their content. The 40 MB input limit is checked separately from format errors. Decoder attribution and licenses are in `public/vendor/`.

Enable **Mask** to limit an edit to a selected area. With **Auto mask** enabled, enter a description and click **Edit image**: Arcshift creates the mask when needed and continues to generation automatically. **Edit mask** also creates the mask when needed, then opens it for correction. A corrected mask is reused until the source image, description or SAM model changes. Turn **Auto mask** off to paint a mask manually. Automatic selection requires ComfyUI's `SAM3_Detect` node and a SAM3 model exposed by `CheckpointLoaderSimple`; painting works without SAM. The editor supports zoom, pan, invert and clear. **Margin** expands the selected area; **Feather** softens its edges. Masked edits crop with context, constrain the latent noise, and composite back into the working source, preserving pixels outside the effective mask. The same approval step controls saving.

Arcshift keeps source and reference files, painted masks and pending selection tasks in `User/drafts/`. Selection jobs can be canceled independently and resume after a page reload. Prepared PNGs are uploaded into ComfyUI's default input directory with content-based names. The app does not delete these input files. A changed or missing input is reported instead of silently substituting another image.

## Image 2 Image

**Image 2 Image** adapts `workflows/KREA 2 I2I.json`. Attach a source below **Prompt** in the left column. Turn on **Image Library** to see the folder chosen during setup, which defaults to `input/pasted` for existing libraries. Pick a subfolder, open it in Explorer, and adjust the gallery from two to five columns. Arcshift remembers the folder and gallery size in `User/`. Use **Paste image**, press **Ctrl+V**, or drop an image to save it in the selected folder and select it as the source. In **All folders**, images are saved in **Root**. Create new folders in Explorer and click **Refresh** to list them. Direct attachments are restored from `User/drafts/` and prepared in the workspace input folder when queued. Both source modes use ComfyUI's standard image loader.

Enter a prompt for the result. Each job captures its source and settings independently and uses the shared queue, preview, approval and save controls. Settings and LoRA presets are separate from the other panels. The source is resized with area sampling and center-cropped to the output dimensions before VAE encoding. Denoise starts at 0.73. Lower values retain more of the source. Direct inputs are capped at 16 MP and aligned to 16 pixels before upload. Output dimensions support KREA's 8-pixel grid up to 16 MP. Photo Finish starts off. Saved Character presets and settings remain available for future use.

## MiniMax H3 Image and RefMod

**MiniMax H3 Image** uses the native ComfyUI 0.45.0+ image graph for text-to-image in Image Generation and image editing in Image Edit. Choose Euler (the default) or LCM for the six-step checkpoint schedule. The default canvas is 4 MP. Choose up to 16 MP and attach up to 15 additional images in Edit. Refer to the source as `<Picture 1>` and number the other pictures in attachment order. The two H3 workflows share their LoRA preset library. The model uses the W4A8 MiniMax H3 Image checkpoint, the Qwen3-VL-32B encoder from H3 video and the MiniMax H3 Image FP16 VAE by default. Prompt expansion is optional and can use the installed Pruna upsampler. Approved images save under `MiniMax-H3-Image`.

In **MiniMax H3 Image** and **Video Generation**, choose a visual reference in the **RefMod** tab and turn it on with the switch. Turning it off keeps the selected reference and strength. In **Text to Image**, an active RefMod reconstructs its first stored image as `<Picture 1>`. With RefMod off, **Empty image reference** can send a black 1024 × 1024 image to the text encoder for comparison. Use **Create RefMod** to add a visual reference from photos or **Delete** to remove the selected item from the shared library.

New RefMods are saved under `User/refmods/`. Existing RefMods are still available from the ComfyUI library. If ComfyUI was already running when you updated Arcshift, let its queue finish, shut it down, and run **Start Arcshift.bat** to enable the new folder.

## Character

### Photo Remix

Select a saved Krea 2 LoRA character and add a primary image. Turn on **Image Library** below the prompt to choose it from the shared gallery in place of the picker. The prompt is optional. A character can define a trigger word and appearance traits. **Describe image** uses a vision model through LM Studio to help write the prompt. Turn off **Use image in Krea 2** to run from the written description without image conditioning.

### Character Swap

Create a character with two to six identity photos and an optional avatar. In the character editor, **Mosaic** combines the photos into one reference. **Individual** sends each photo separately in gallery order. Arcshift saves the choice with the character. Add a pose image or turn on **Image Library** below the prompt to choose one from the shared gallery. Add up to four optional references for clothing, objects or details. Their picture numbers follow the identity references. The prompt can also request changes on its own. Arcshift loads the Character Swap LoRA for this workflow. If it is missing, open Character Swap and choose **Set up LoRA** to download it. Image Generation and Image Edit with MiniMax H3 Image only need the shared base models.

## Video Generation

**Video Generation** uses `workflows/MiniMax H3.json`. I2VA uses an attached, dropped or pasted first-frame image; T2VA generates from text without reading or uploading an image. Both generate video and audio at 24 fps. Total Pixels (MP) shows only megapixels and follows the first frame's aspect ratio in I2VA; T2VA uses the last Dimensions ratio (initially 1344:768). Dimensions includes horizontal, vertical and square resolution presets, plus editable width and height. Manual dimensions show Custom; choosing a preset updates both fields and persists the size. The resolved size uses H3's 32-pixel grid, and the displayed duration reflects its 17k+5 frame grid, capped at 379 frames to stay within 16 seconds. First-frame images are center-cropped to the chosen output canvas.

**Enhance** runs before H3 and keeps a separate switch for each video mode. In I2VA, **Send input image to LM Studio** uses the first frame already attached under Video input. It starts enabled. Turn it off to enhance from a written direction while H3 still uses the first frame. T2VA requires a written direction and has an optional **Reference image** restored from `User/drafts/`. With a reference, LM Studio extracts the relevant visual details first, then uses them with your direction and preset to draft a prompt. **Connection and options** uses the same controls as image Enhance and defaults to the local LM Studio server at `127.0.0.1:1234`. Each mode has its own built-in preset, and editable custom presets are shared across video modes. **Automatic** selects an available vision model.

Video Enhance uses Arcshift's `ArcshiftVideoEnhance` ComfyUI node in `comfy_nodes/`. **Start Arcshift.bat** registers that folder by passing `arcshift-model-paths.yaml` to ComfyUI. After updating Arcshift, restart an already running ComfyUI once to load the node. If you start ComfyUI separately, pass `--extra-model-paths-config` with the full path to `arcshift-model-paths.yaml`.

The panel exposes sampler, scheduler, steps, a video-length slider from 1 to 16 seconds with integer snap points and visible ticks, sparse ratio, Low VRAM, H3 cache, noise seed and LoRAs. Both video modes can use visual RefMods from the MiniMax H3 Image library with strength from 0 to 1. A collapsed Models section selects the H3 diffusion model, text encoder and video/audio VAEs. The cleaned defaults in `workflows/MiniMax H3.json` retain the supplied model selections, SLA settings, low-memory patches and CPU cache. Core `MiniMaxH3ImageToVideo` handles both modes with a joint audio/video latent; PlagueKind's SLA, cache, LoRA loader and AdaLN fix remain in the model path. Reference-to-video, last frames, sharpening, interpolation and upscaling are omitted. Settings, LoRA presets and the restored first frame are independent from other panels. Each job snapshots its inputs and uses the shared queue, video review, approval and discard. Approved outputs save under `VideoGeneration`.

**Continue video** works in I2VA and T2VA after approving a video of at least 39 frames generated with the companion addon's H3 continuation nodes. You can leave First frame and RefMod empty. The continuation uses the last 39 frames of the saved audiovisual latent and keeps the original canvas, model, VAEs, LoRAs, sampler settings and any RefMod used. Enter the next action and the length of the new footage. Arcshift reviews and saves that footage as a separate clip, with the repeated context trimmed from both video and audio. Approve it to continue again. **Continue last approved video** restores the last eligible source after reloading Arcshift, while its ComfyUI history and latent state are still available.

## Post Processing

**Post Processing** keeps separate image and video sources in `User/drafts/`. Switch between them in Input, choose or drop a file, or paste an image. In Settings, enable any combination of effects. Use the chevron on each row to show or hide its controls. A job captures the current source and applies the enabled effects from top to bottom in one ComfyUI workflow, with one preview and approval for the final result. Video shows Upscale and Low quality. Image effect settings are retained when you switch back. Settings are independent from generation and editing. Outputs use the shared queue, completion sound, approval and discard controls. Video previews preload playback data when selected and support seeking; approvals resume after a reload. Switching jobs unloads the previous video, and the media proxy cancels upstream transfers as soon as the browser abandons them. Status polling preserves the active player. Approved images save as PNG and videos as H.264 MP4 with the `PostProcessing` prefix in ComfyUI's default output directory. Both video panels send SaveVideo's dynamic format inputs as flat API keys (`format`, `format.codec`, `format.codec.encoding`, `format.codec.encoding.crf`).

- **Upscale** adapts the supplied SeedVR2 workflow, retaining its 7B sharp DiT, tiled VAE, CPU offloading and Lab color correction. Move the multiplier slider from ×1 to ×4 in 0.25 steps (default ×2), with marked snap points. Arcshift previews the output size; the core `GetImageSize` and `ComfyMathExpression` nodes calculate it from the actual image or decoded video frames. Aspect ratio is preserved, the short edge rounds to even pixels, and the longest edge is capped at 16,384 px. Advanced controls include models, device, block swapping, VAE tile size/overlap and noise. Video uses batches of 1, 5, 9, 13… frames and optional temporal overlap, then restores source audio, frame rate, bit depth and color space. Torch compile, the unused dataset branch and watermark from the source workflow are omitted.
- **Image Processing** adjusts exposure, brightness, contrast, saturation, vibrance, warmth, tint, highlights, shadows, gamma and sharpness without a model. Neutral settings pass pixels through unchanged. It preserves dimensions and the alpha channel.
- **Photo Finish** applies the same image finish as the generation workflows. It uses their shared look presets and its own finish seed. The source dimensions and alpha channel are preserved.
- **Low quality** adapts `LOW QUALITY.json`. The three starting looks are Social Media Repost, Old phone and Heavily reposted, with strength, blur, blockiness and noise sliders. Video also exposes motion smearing and preserves its audio and frame rate. The same H.264 compression effect is available for still images while keeping their alpha. Strength 0 bypasses the effect; exporting video still performs the final H.264 encode.

Post Processing applies color, finish and downgrade effects with nodes included in `comfy_nodes/arcshift_workflows`. Upscale uses SeedVR2 and offers setup in Post Processing when the package is missing. After updating Arcshift, load the bundled nodes by restarting ComfyUI through the Arcshift launcher. SeedVR2 may download a selected model if it is not already installed, following that node's own behavior.

Image files use the same 40 MB decoder limit and local HEIC conversion as the other panels. Videos accept MP4, MOV, WebM, MKV and AVI up to 256 MB, subject to ComfyUI's configured upload limit. Sources upload through ComfyUI's normal input API with content-based names and are verified before queueing. Video operations decode native frame batches in memory, so clip length and resolution affect RAM use as well as VRAM. Temporary review videos remain in ComfyUI's temporary directory; final saving happens only after approval.

## Local files and settings

Arcshift listens on `127.0.0.1` and stores your settings, presets, drafts and queue state in the gitignored **`User/`** folder. Keep that folder to carry your profile between installs. Input and output folders follow ComfyUI's configuration and can be customized per workspace.

Review previews omit embedded workflow metadata. The **Save output metadata** setting controls what is embedded in final saves.

### ComfyUI paths and startup

ComfyUI manages input, temporary, and output paths. Arcshift stages I2VA first frames with `type=temp` and other uploads with `type=input`. It verifies each source through ComfyUI before queueing it. Prepared images are uploaded again for each edit so deleted or unavailable files are not reused. Generation and editing keep the `ComfyUI` filename prefix; Post Processing uses `PostProcessing`. Both use ComfyUI's default output directory. The app does not create image directories or change ComfyUI configuration.

The app listens on `127.0.0.1` only. `COMFYUI_URL` defaults to `http://127.0.0.1:8188`; `PORT` defaults to `3001`.

The power button beside the connection status offers **Shut down** and **Restart** for both Arcshift and ComfyUI. Either action interrupts running and queued generations. On Windows, Arcshift verifies that the process listening on the configured ComfyUI port is running `ComfyUI/main.py` before stopping it. If that check or the stop fails, Arcshift stays open and shows the error. **Restart** waits for both services and reloads the current tab. **Start Arcshift.bat** can also start both services after a shutdown. Closing only an Arcshift server console with Ctrl+C leaves ComfyUI running.

## Implementation and tests

`workflow.mjs` adapts `workflows/KREA 2.json`; `klein.mjs` builds the cleaned image-edit graph from `workflows/KLEIN EDIT.json`; `i2i.mjs` adapts the cleaned `workflows/KREA 2 I2I.json` and reuses KREA generation; `post.mjs` adapts the cleaned SeedVR2 and LOW QUALITY workflows; `video.mjs` adapts the H3 model, sampling and LoRA defaults. Inactive branches, face detection, duplicate resizing, and unused mask inputs from the original edit workflow are omitted. `server.mjs` connects to ComfyUI, and `public/` contains the interface.

Run `npm test` or `node --test test/*.test.mjs` for validation, conditioning, masking, uploads, media seeking, queue behavior and approval with simulated ComfyUI. Browser checks are `node test/i2i-browser.mjs`, `node test/post-browser.mjs`, `node test/video-browser.mjs` and `node test/media-browser.mjs`, using an installed Playwright package (`STUDIO_PLAYWRIGHT` can point to it) and headless Edge (`STUDIO_BROWSER_CHANNEL` selects another installed channel). Set `STUDIO_POST_VIDEO` to a short playable MP4 for the video/media browser checks. Use a full-size MP4 with `test/media-browser.mjs` to check playback, seeking, replay and release across job changes. `test/video-native.py`, run with portable Python and a JSON file returned by `saveVideoInputs()`, executes core H3 conditioning and a real CPU MP4 export through ComfyUI, verifying frames, frame rate, H.264 and audio. The companion addon's `tests/test_post_processing.py`, `tests/test_image_approval.py` and `tests/test_low_quality_video.py` verify real CPU image effects, native video encoding/audio and the approval protocol. These checks do not validate H3 or SeedVR2 model inference or segmentation quality.
