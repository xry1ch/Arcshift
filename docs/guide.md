# Arcshift guide

[Back to the README](../README.md)

## Setup

Arcshift is a Windows workspace for generating, editing and reviewing images and video with local ComfyUI. Choose a task in the top tabs. In **Image Generation**, the workflow selector beside the title offers **Krea 2** and **MiniMax H3 Image**. In **Image Edit**, it offers **Klein 9B**, **MiniMax H3 Image** and **Qwen Image 2.1**. Each task remembers its last workflow. Each workflow keeps its own prompt and settings, and a fresh draft inherits the visible prompt when you switch within a task. A mark on the left edge of an adjusted numeric field or selector indicates a change from its default. Hover over the marked field to see that default. The desktop workspace starts with the prompt or the Post Processing input, followed by settings, preview and queue. Each settings tab opens its own panel. **Widen prompt** gives the editor more width while keeping the preview in place. Press **Escape** while editing to restore the original width. Arcshift requires Node.js 22.4 or later. Generation requires a local ComfyUI instance with the models and nodes for the selected workflow.

1. Run **Start Arcshift.bat**, or **Start Arcshift.vbs** for no console flash. Arcshift opens at <http://127.0.0.1:3001> as soon as its server is ready. On a standalone installation, **Welcome to Arcshift** looks for ComfyUI Portable in common locations. Pick a detected folder or enter the full folder path, then click **Save and start**. Arcshift remembers the folder in `User/comfy-installation.json` for the next launch. To install ComfyUI first, open the [ComfyUI Portable guide](https://docs.comfy.org/installation/comfyui_portable_windows).

   Arcshift also recognizes the existing Portable installation when its launcher is above the Arcshift folder. With a known installation, both services start together and the startup cover shows connection progress until the workspace is ready. Keep the Arcshift `User/` folder to use your current settings, presets and drafts from any browser. The launcher reuses running services. After an update it can replace an outdated Arcshift server while ComfyUI and its queue keep running.
2. Review **System check** and choose the activities you want. **Models & nodes** lists the workflows for those activities. A switch selects the recommended files for one workflow. Expand **Files and sources** to change the selection or open the source. **Locate files** checks your ComfyUI folders again. The total counts each missing file once.

   Krea 2 needs one checkpoint, either Kroma Turbo OPD or the official Turbo FP8. It also powers Image 2 Image and Photo Remix. Character Swap has its own switch. For video, choose MiniMax H3 Video for prompts and frames or Video with references for REF2VA. Video Edit shares REF2VA, the H3 encoder and both VAEs, and also needs a vision model and SAM 3.1.

   **Install nodes** adds supported packages from fixed Comfy Registry releases. Use the source links for manual packages. After queued work finishes, **Restart and check** reloads ComfyUI. **Set up later** lets you continue with incomplete workflows. **Optional features** lists additional nodes by effect. You can also check the local LM Studio connection for supported activities. Arcshift saves confirmed steps in `User/onboarding.json`.
3. **LoRA folders** uses the full ComfyUI LoRA catalog by default. This step is skipped when only Post Processing is selected. Turn off the global search to choose a top-level folder under `models/loras` for each model. A selection such as `Krea/` includes all its subfolders. You can also enter a relative folder path. An empty field uses the full catalog. This only filters the pickers, so saved LoRAs and characters remain usable.
4. **Inputs & outputs** shows the input and output roots configured for ComfyUI Portable. Keep the defaults or select a workspace under **Customize by tab** to set relative input or output subfolders and an output filename prefix. Blank fields inherit the workflow defaults. The separate **Image 2 Image gallery** can use any existing folder inside the configured input. Leave it blank to keep an existing `input/pasted` library.
5. Preview **Midnight**, **Light** or **Retrowave**, then select **Review setup**. The summary shows which workspaces are ready and what each incomplete workflow needs. Choose **Review requirements** to go back, or select a workspace and click **Open workspace** to save the theme and start. The first ready choice is selected unless you followed a workspace link. Reopen the wizard from **Settings → General → Open setup**. Closing a reopened wizard keeps your previous preferences. Files and nodes you explicitly installed stay installed.
6. Enter a prompt, adjust the settings, and click **Generate image**. The action becomes **Add to queue** while Arcshift has active jobs.
7. **Approve and save** resumes the bundled `ArcshiftImageApproval` node and saves through `ArcshiftSaveImageMinimal`. **Discard** stops the workflow before the final save. Review previews omit embedded workflow and source metadata. The final save follows the output metadata setting.

To preview the first-run onboarding on Windows, run `node start.mjs --preview-onboarding --open`. Arcshift opens at a separate browser address and starts the ComfyUI Portable installation you choose in a dedicated local process. Hardware, installed models, LoRA folders and storage paths come from that installation. The preview keeps setup choices in the session and uses temporary ComfyUI runtime folders. **Download selected** installs the missing files you choose into the selected ComfyUI models folder. Node installation is simulated in this preview. Press **Ctrl+C** in the preview terminal to stop the preview and its ComfyUI process.

The official FLUX.2 Klein 9B checkpoint requires accepting its terms on Hugging Face. Launch Arcshift with an authorized read token in the `HF_TOKEN` environment variable to download it from the app. Existing local copies are detected without a token.

If a workspace is missing required models, **Set up models** opens its missing files, source links and ComfyUI folders. Install the files and use **Check again** to unlock the workspace. Arcshift keeps your current selection while it is available. If the default is missing, a compatible file can unlock the workspace. **Settings → Models** marks that row **Compatible** and still lets you download the recommended file. Hover over the status to see which alternative was detected.

You can keep diffusion models together in ComfyUI's `models/diffusion_models/` folder or its subfolders. Arcshift uses known filenames and reads SafeTensors headers to identify custom Krea 2, Klein 9B, Qwen Image 2.1 and MiniMax H3 checkpoints. Folder names do not determine compatibility. The bundled nodes also support loose SafeTensors files directly in `models/`, including recognized text encoders and VAEs. These appear with the `@root/` prefix. Restart ComfyUI through Arcshift after updating the bundled nodes. An unrecognized checkpoint may be absent from the picker.

[![Arcshift setup with model choices, per-file checkboxes and source links](media/onboarding.webp)](media/onboarding.webp)

*The model selection step in the setup preview.*

## Workspace preferences

Open **Settings** beside the ComfyUI connection indicator and select **Save changes** to apply your choices.

- **General → Startup workspace** opens Image Generation by default. Pick any visible workspace or use **Last used** to return to the previous tab and workflow. Direct links always open their destination.
- **Remember prompts** restores draft text and includes it in recent saves. **Remember media** restores attached images, masks and videos. Both start on. Upgrading keeps the previous combined setting for both. Turning either off clears that part of the stored drafts while keeping the current session usable. Turning off prompts also removes prompt text from recent saves. Explicitly saved presets, templates and output files stay intact.
- **Save output metadata** independently controls whether new output files embed prompts and workflow details. Turn it off as well if you want to share files without these details.
- **Appearance → Visible workspaces** controls which tabs appear in the top bar. Keep at least one checked. Hiding your startup workspace selects the first visible one. A direct link, **Send to** or **Reuse settings** can temporarily show a hidden tab until you leave it.
- **Reduce animations** skips decorative motion and transitions. When off, Arcshift follows your system setting.
- **ComfyUI → Free VRAM** starts off. Choose **After queue** or a delay of 5, 15 or 30 minutes. After an Arcshift job, the server waits for ComfyUI's running and pending queues to empty, including reviews and jobs from other clients. New work restarts the delay. Unloading models can slow the next job.

## Queue and review

**Recent saves** keeps eight saved image and video jobs by default. In **Settings → Queue & notifications**, choose 4, 8, 16 or 32 entries. Lowering the limit removes older entries from history and keeps the output files. **Simplify queue** hides recent saves without clearing them. Click a thumbnail to open the output. When available, **Reuse settings** opens the original workspace and restores the actual seed. **Clear queue** removes recent saves and failed or unavailable jobs. It keeps output files, timeline clips, pending reviews and active jobs.

Choose **Reuse settings** on a job submitted in this tab to load its parameters and seed without queuing a copy. Check the current input media, adjust the settings and generate again. The live shortcut is available when **Remember prompts** is on. After a reload, use **Recent saves** for saved results.

Turn on **Auto approve** in the queue header to save new image and video jobs automatically across all workspaces. The switch starts off and remembers your preference. Jobs keep the setting they were queued with. Arcshift processes automatic approvals while its server is running. Director’s Sequence Builder uses its own Auto or Review setting. Replace original always requires manual review.

**Animate** copies the review preview and its submitted prompt to an I2VA draft, then closes the image review. With **Remember media** enabled, it keeps the first frame in `User/drafts/` without saving it to ComfyUI Output. Click **Generate video** when the draft is ready.

**Send to** copies a preview under review or a saved result into the destination's source slot. **Image Edit** opens the last editing workflow you selected. From Image Generation, Image Edit and Character, **Video Generation (I2VA)** sets the first frame and keeps your video prompt. Images and videos can also go to Post Processing. The original review stays open.

Drop a PNG or MP4 onto **Preview** to load compatible generation settings. PNG parameters can restore prompt text, seed, dimensions and sampling. Embedded ComfyUI graphs can also identify the H3 workflow, model and LoRAs. Check any source media before generating. The metadata does not contain the original attachments.

Settings, queue entries, and the selected job are stored in `User/`; pending approvals resume after reloading. Restarting ComfyUI or clearing its history may remove a job.

**Sound** in **Queue & notifications** and the switch beside Preview control the same chime. It starts off and plays once when a result needs approval or is saved automatically. Interact with the page after reloading to allow audio.

**Desktop notifications** starts off. Turn it on and save to request permission in this browser. Keep the tab open in the background to get an alert when a result needs review, a job fails or the queue finishes. Alerts omit prompts and filenames. If notifications are blocked, allow them in the browser's site settings and reopen Settings.

The generation timer beside **Preview** works across the generation and post-processing workspaces. It starts when ComfyUI begins executing the job and stops when the result enters manual review, excluding queue time, approval and final saving. The duration stays with its job when switching selections or reloading during review. Timing is available for jobs started while this Arcshift version is connected to ComfyUI.

`node test/timing-browser.mjs` checks the shared timer across all five panels, including queue exclusion, selection changes, review reloads, saving and narrow layouts. It uses the same Playwright setup as the other browser checks below.

The preview keeps a fixed frame for landscape and portrait images. In **Image Edit**, **Compare** starts on and reveals the submitted source with a draggable divider. Click the image to open the large viewer, which keeps the same divider position. Scroll to zoom and drag to pan, or use the zoom buttons and **Fit**. Click outside the image or press Escape to close. Use +/− to zoom, arrow keys to pan, and 0 to fit. Focus the divider to adjust the comparison with the arrow keys.

## Workspaces

[See the supported workspaces and models](../README.md#workspaces).

## Workflow settings and presets

In Image Generation, switch between **Text** and **Fields** to edit the same prompt. Fields recognizes Subject, Outfit, Pose, Setting, Camera and Style at the start of a line followed by a colon. Unlabelled text starts in Subject. Editing a field creates one labelled section per populated field.

Select the current resolution to browse sizes by orientation, or type the width and height in pixels. The arrows swap the two sides. With H3 Image, they reverse the aspect ratio.

To reorder LoRAs, hold the space between controls on a row until it lifts, then drag. With a control focused, use Alt + Up or Alt + Down.

**Settings** groups sampling, canvas, seed, and Photo Finish. Use the chevron beside a heading to fold its controls while keeping their settings active. **Advanced** contains the base model, text encoder, VAE, and conditioning options. Open **Enhance** in Image Generation or Image Edit to choose an LM Studio model and set temperature. Klein 9B includes three system prompt presets. You can create, edit, rename, and delete your own Enhance presets. Enable the LM Studio Local Server to list installed models.

In **Enhance**, enter a **Trigger word** to keep a LoRA keyword or phrase in the final prompt. Arcshift adds it if LM Studio leaves it out. Once an enhanced image reaches review or is automatically saved, **Use last enhanced prompt** lets you reuse the text in that workspace and change the trigger without running LM Studio again. Your draft stays editable. Select **Use draft** to return to it. Reloading turns the switch off. The last result stays available across reloads when **Remember prompts** is on.

**Photo Finish** is optional in the image workflows. Choose Workflow default, Soft daylight, Warm snapshot, or Low-light phone, or save your own finish settings. The same presets are available in Post Processing. Applying one changes the look and keeps the current seed preference.

Krea 2 keeps its original sampling settings and conditioning. LoRA stacks start empty. Reset workflow settings clears the active stack and restores the models selected during setup. Face Detailer remains bypassed. **Generate image** adds another job with the current settings, even while a previous job is running. The **Queue** lists each job and its status; select a row to review its result or use its right-hand **Cancel** button. ComfyUI runs jobs sequentially and waits for each image's approval before continuing.

The LoRA preset selector saves named combinations, including the list order, enabled switches, model strengths, and separate CLIP strengths. **Save** creates a preset or updates an existing name. An asterisk marks unsaved changes. The trash button deletes the selected preset and keeps the current LoRA configuration.

Arcshift keeps custom LoRA, Character, Enhance, and Photo Finish presets in `User/presets.json`. Workflow settings, selected LoRAs, queue and interface preferences are saved in `User/workspace.json`. Arcshift starts with its shipped defaults when `User/` is empty. Git ignores the entire `User/` directory.

### LoRA library

Choose **Add LoRA** or click a LoRA name to open the shared library. When LoRAs span multiple folders, select a folder tab to search within it. **Root** shows files directly in the common folder. **All** shows everything available to the current workflow under **Settings**. Subfolders have their own tabs.

Search by name or folder, then select a card. Replacing a LoRA keeps its position, enabled state and strengths. Star a card to move it to the front wherever it appears.

Library cards show `Cinematic_trnT_int8` as **Cinematic Trnt Int8**. Turn off **Settings → LoRA folders → Normalize LoRA names** to display the original names. Both forms work in search either way. The model files and paths stay unchanged.

**Settings → LoRA folders → Auto-fill LoRA details from Civitai** is off by default. Turn it on, save and restart Arcshift. At each startup Arcshift checks local files under `models/loras` in the background, including subfolders. It sends SHA-256 hashes to Civitai and keeps files and filenames local. A verified match fills missing covers, version links and trigger words. Existing values stay in place. Check progress in **LoRA folders** and reopen the picker to see new details.

Arcshift caches results in `User/lora-civitai-cache.json`. Unchanged matches are skipped on subsequent starts. Unmatched files are checked again after seven days. Turning the option off stops the scan and keeps imported details.

Use the pencil on a card to edit its cover, source URL and **Trigger words**. Pasting a Civitai model link requests its public metadata and first available image from Civitai. A version link selects that version. Otherwise Arcshift matches the local filename or uses the first version. **Next cover** cycles through the images. You can also choose a local cover or paste it with **Ctrl+V**.

In **Manage LoRA**, type a word or phrase and press **Enter** or **Add**. Click a tag to copy the phrase, use **×** to remove it or choose **Copy all**. Save to keep the details in `User/loras.json` and images in `User/lora-covers/`.

Removing a row only changes the stack. **Manage LoRA → Delete → Delete file** permanently removes the selected file from ComfyUI’s local `models/loras` folder. Check the path before confirming. Presets and characters that use that file will need a replacement.

## Image Edit

**Image Edit** accepts a source image by choosing a file, dropping it on the image slot, or using **Paste** beside the source heading. All three workflows share the original source and remember their references separately. In Klein, **Processing size** keeps the image's orientation and reduces it only when needed: Original, 2 MP, 1 MP, or 0.5 MP. Dimensions are rounded down to Klein's 16-pixel grid; the working image is also the output size. Original is limited to 16 MP. A second **Reference image** is optional and is capped at 1 MP. Describe the intended transfer in the prompt, for example, “Use the jacket from image 2 on the person in image 1.” Each queued edit captures its own images, mask and settings.

**Qwen Image 2.1** accepts up to nine optional references. Use `<image1>` for the source and `<image2>` through `<image10>` for references in attachment order. **Settings** includes the sampler, scheduler, CFG, steps, seed and Photo Finish. The workflow starts at 1 MP with 25 steps, CFG 1, Euler and Simple. **LoRAs** uses its own presets, **Enhance** uses LM Studio, and **Mask** preserves the source outside the selected area. **Advanced** includes the model, text encoder, VAE and KV cache controls. Use the negative prompt with CFG above 1. **Set up models** locates or downloads the base model, text encoder and VAE.

Klein uses native reference conditioning and the original Flux2 scheduler. Settings and named LoRA presets are separate from Image Generation. Advanced contains the base model, encoder, VAE, CFG, and automatic mask model. The Enhance tab starts with edit-focused prompts.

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

**Enhance** runs before H3 and keeps a separate switch for each video mode. Image, Text and References accept any LM Studio language model. **Automatic** picks the first available model in the list. Models marked **VL** support vision.

Once a video reaches review, turn on **Use last enhanced prompt** in **Enhance** to see the last enhanced video prompt and send it directly to H3. **Use draft** returns to the editable prompt. Reloading turns reuse off. The last text remains available when **Remember prompts** is on.

With Enhance and a vision model, **Send input image** shares one frame with LM Studio alongside the prompt. Continue uses the last frame of the selected clip. For a new video, Image and References modes use **First frame** if attached. Character and numbered references stay with H3. Turn the switch off or choose a text-only model to enhance just the prompt. In Text mode, a VL model can also use an optional **Reference image**. Switching to a text-only model keeps that image in your draft and skips the upload.

**Connection and options** uses the same controls as image Enhance and defaults to the local LM Studio server at `127.0.0.1:1234`. Each mode has its own built-in preset, and editable custom presets are shared across video modes.

Video Enhance uses Arcshift's `ArcshiftVideoEnhance` ComfyUI node in `comfy_nodes/`. **Start Arcshift.bat** registers that folder by passing `arcshift-model-paths.yaml` to ComfyUI. After updating Arcshift, restart an already running ComfyUI once to load the node. If you start ComfyUI separately, pass `--extra-model-paths-config` with the full path to `arcshift-model-paths.yaml`.

The panel exposes sampler, scheduler, steps, a video-length slider from 1 to 16 seconds with integer snap points and visible ticks, sparse ratio, Low VRAM, H3 cache, noise seed and LoRAs. Both video modes can use visual RefMods from the MiniMax H3 Image library with strength from 0 to 1. A collapsed Models section selects the H3 diffusion model, text encoder and video/audio VAEs. The cleaned defaults in `workflows/MiniMax H3.json` retain the supplied model selections, SLA settings, low-memory patches and CPU cache. Core `MiniMaxH3ImageToVideo` handles both modes with a joint audio/video latent; PlagueKind's SLA, cache, LoRA loader and AdaLN fix remain in the model path. Reference-to-video, last frames, sharpening, interpolation and upscaling are omitted. Settings, LoRA presets and the restored first frame are independent from other panels. Each job snapshots its inputs and uses the shared queue, video review, approval and discard. Approved outputs save under `VideoGeneration`.

### References and templates

Start in **Standard**. Choose **Image**, **Text** or **References** in Input. References requires a MiniMax H3 model with REF2VA support. Arcshift can identify named REF2VA checkpoints and also offers custom H3 video models whose capabilities you can verify. Click a tag to insert it into the prompt. Soundtracks selected on video references take the first audio numbers.

In **References**, you can choose a saved H3 character above the prompt or use **New character**. The library and edits are shared with **Character Swap**, but each workspace remembers its own selection. **Remove** clears the video selection without deleting the character. Image and Text modes ignore this selection.

Click the character’s picture tag to insert it into your prompt. **Mosaic** uses `<Picture 1>` for all identity photos. **Individual** assigns one picture per photo in order. Other images follow those numbers, so check existing tags when changing characters or presets. The character can be the only reference and counts toward the nine-image limit.

Use **Preset** under the character to switch between **Original** and other photo sets. Select **+** to add a named preset with two to six photos, its own avatar and photo mode. The pencil beside the preset edits that set. The pencil beside the character edits the original. Character Swap, Video Generation and Video Edit share the presets and remember their selections separately.

With **Individual**, turn on **Use first photo as first frame** to start a video on the selected set’s first photo. This uses the same image as `<Picture 1>` without taking another reference slot. Turn it off to return to a manually attached frame.

In **References**, attach an optional **First frame** to guide the opening composition. For a turn, use a rear view here and add a frontal portrait under **Add references**. Try `The woman from <Picture 1> turns around and looks into the camera.` The frame has its own slot, separate from Image mode, and takes no reference number. Add at least one regular reference. Total Pixels follows the frame's aspect ratio. Fixed dimensions center-crop it. The guide applies to the opening shot only and requires ComfyUI's `MiniMaxH3AddGuide`.

Open **Templates** beside **Prompt** in either view. Continuing a clip opens its own set of templates. Hover over a name or use the arrow keys to preview the text and check which media it needs. Select a template to replace the prompt, then edit it freely. **Undo** or Ctrl+Z restores the previous prompt before your next edit. Selecting a template leaves the generation settings and media unchanged.

Use the star to pin a favorite or **Save current** to name your own prompt. Arcshift saves these choices locally for each mode in the workspace, independently of automatic draft saving. To extend the built-in collection, edit [video-templates.json](../public/video-templates.json) and reload the page.

Use the original video file for references and timeline imports. Arcshift samples the selected interval at 24 fps and resizes each frame as it reads it. References follow the H3 canvas and duration limits. Imports use the chosen output size and center crop. The source file stays unchanged.

- **Identity only** is off by default. Turn it on for a photo to let SAM3 isolate the largest detected person, crop around them and replace the background with neutral gray before H3 sees it. The thumbnail keeps showing your original. This includes clothing and pose. Use a photo of one person for best results. If SAM3 finds nobody, choose a clearer photo or switch it off.
- **Reference quality** sets the short edge of each video guide up to 320 px (Fast), 448 px (Balanced), 576 px (Quality) or H3's standard 768 px (Native, the default). Smaller sizes save memory at the cost of fine detail. The output size, duration and soundtrack settings stay the same. Drafts and continuations retain both reference options.

For a person replacement, try **Identity only** on the portrait and **Balanced** on the clip. Try a prompt like `Replace the person in <Video 1> with the person from <Picture 1>. Follow the movements and camera of <Video 1> and preserve its background and lighting.` H3 regenerates the scene, so details may change.

### Video optimizations

Arcshift manages GPU memory throughout video generation while keeping your chosen resolution and sampling settings. By default, it unloads the text encoder before sampling and frees the H3 model before decoding video and audio. You can adjust both switches under **Performance**.

On Windows with CUDA and ComfyUI Dynamic VRAM, Arcshift also keeps memory available during sampling with **Low VRAM** off. For REF2VA video references, it releases the video and audio VAEs before Qwen processes the prompt and visual references, then reloads them for decoding.

Use **Settings presets** to save video size, sampling, duration and performance for new shots. Select a preset to apply it. Save under the same name to update it. Seeds and their randomization switches stay unchanged, as do the prompt, inputs, models, LoRAs and Enhance settings. To compare two presets, turn off **Randomize seed** and reuse the enhanced prompt. Changing resolution or sampling can still change the shot.

The **Fast**, **Balanced** and **Quality** profiles adjust steps, sparse attention and H3 cache for new shots. Continuations inherit the source clip’s settings.

### Director and continuations

Switch to **Director** to continue clips, insert timed cues, queue up to three takes with seeds 1,000 apart, and work with the timeline. The switch leaves the current draft and queue in place. Select an approved clip on the timeline and turn on **Continue video** below the prompt. If no approved clip is selected, Arcshift offers the last approved video.

Describe what happens next in the usual prompt editor. Choose a method and the number of previous frames under **Transition**. Adjust duration, seed and takes as usual, then press **Continue** or use the generation shortcut. Turn off the switch to restore the previous draft.

The **LoRAs** tab starts with the selected clip’s stack. **Enhance** starts with the workspace’s model and preset. Changes apply to the continuation and leave the original clip and workspace preferences intact.

**Clear timeline** hides all current cuts in the workspace. **Restore cuts** brings them back. Both actions keep saved videos and continuation states intact.

**Dialogue** lets you write the line, speaker, language, delivery, action and soundscape. Insert the text into the prompt or choose **Preview voice** to queue a separate 512 × 512 H3 run and download the temporary FLAC. Adding a WAV, MP3 or FLAC voice reference requires REF2VA. Inserting that dialogue switches the draft to References.

1. Approve a generation or use **Import** to select a section of a local video. Import converts the section to 24 fps and passes it through the current H3 VAEs. Review the prepared clip before approving it.
2. Select a thumbnail and choose **Continue video**. Continuing an earlier clip creates an alternate cut. Switch between endings in the **Cut** menu.
   For clips started from an image, **Settings → Transition → Original image reference** lets you choose a REF2VA model. Use `<Picture 1>` in the prompt to identify the original character or setting. The previous clip still supplies the motion and sound context. The option starts off and follows the selected take. Choose **Off** to return to the original model. This needs **Remember media** and the original file. ComfyUI may clear temporary images on restart.
3. Use **Native guides** as a baseline. **Lock context** freezes the previous video tokens during sampling. **Blend tail** regenerates part of the overlap. Both experimental methods use the previous audio as a guide. Compare them with the same prompt, context length and seed.
4. **Play all** plays the approved files in order. **Render MP4** decodes the original saved states and encodes the selected cut once. With Blend tail, the render uses the new transition in place of the previous shot’s final frames. At 39 frames of context, this replaces 13 frames and keeps the original audio through the cut.

H3 adds footage in 17-frame increments. The continuation slider shows the closest available duration at 24 fps. For example, 5 seconds with 39 frames of context samples 158 frames and keeps 119. Expand **Generation** under the timeline for elapsed time by phase when progress events were available. Sampler startup includes the first step. Waiting in the queue, approval and final saving are excluded.

### Enhance audio

After **Approve and save**, choose **Enhance audio** under the saved video. You can also open a clip from **Recent saves**. In Director, **Render MP4** assembles the cut with its original sound. Choose **Enhance audio** on that render to process the entire sequence once. Improving an individual clip does not change the timeline or future renders.

ClearVoice isolates the existing speech. MMAudio generates a new background. Choose **Dialogue** for visible speakers to avoid generating voices from mouth movement. Describe the setting or leave the field blank for quiet room tone. **Follow action** uses the video for synchronized effects. The description applies to the whole video. Set **Background level** to zero for speech only.

Choose **Preview audio** and switch between **Original** and **Enhanced** under the preview. **Approve and save** creates a separate MP4. **Discard** keeps only the original. Longer videos use overlapping windows of up to eight seconds with half-second crossfades. The sound can vary between windows.

For local setup, install ClearVoice and [ComfyUI-MMAudio](https://github.com/kijai/ComfyUI-MMAudio) with their dependencies in ComfyUI’s Python environment. Put [last_best_checkpoint.pt](https://huggingface.co/alibabasglab/MossFormer2_SE_48K) in `models/clearvoice/MossFormer2_SE_48K`. Install the [FP16 weights](https://huggingface.co/Kijai/MMAudio_safetensors) for Large 44k v2, VAE 44k, Synchformer and Apple DFN5B CLIP ViT-H-14-384 in `models/mmaudio`. The node downloads BigVGAN 44 kHz on first use if absent. Restart ComfyUI with the updated Arcshift nodes.

### Sequence Builder

**Enhance prompts** uses the video Enhance settings for each pending clip, including sequences that start from an approved clip. Reopen the builder to change the switch for the remaining shots.

In Director, open **Sequence Builder** on the timeline. Start from the current image, text or references, or choose an approved clip from the current cut. Starting from a clip adds new footage after it. Set the clip count (up to 64), default seconds, transition and context. Each row generates one take. Edit the prompts and durations, move rows with the arrows and check the total new footage at 24 fps.

**Global LoRAs** starts with the active stack for the chosen input. Clips marked **Global** follow this list. Choose **Customize** to edit a copy for one clip, or **Add LoRA** on the clip to add to that copy. Click a model name to search for a replacement. Removing every model disables LoRAs for that clip. **Reset to global** follows the shared list again.

- **Review** starts selected. In Preview, choose **Approve and save** to advance, **Regenerate clip** for another take or **Discard** to pause at that shot. Reopen Sequence Builder before approving to edit later clips.
- **Auto** approves and saves each clip in this sequence. The server queues the next shot once the previous clip and its continuation state are saved. Other jobs still follow their own approval settings.

**Pause** lets the current clip finish. In Auto, **Pause & edit** also opens the pending rows. **Resume** continues from the last saved clip. If a clip fails or is discarded, edit its row and resume. When no shot is running, **Redo from here** lets you replace a section as a new cut while keeping the original files. Use **Render MP4** on the timeline for the joined video.

One plan runs at a time. You can close the browser and reopen it while the Arcshift server and ComfyUI stay running. The server keeps the plan in memory. Ending the plan or restarting Arcshift clears the remaining prompts and keeps approved clips.

### Finish a shot

Select an approved thumbnail and choose **Finish clip**. Review and save the result as a separate MP4. The timeline and future continuations still use the original shot.

- **Latent Upscaler** needs a MiniMax H3 latent upscale model in `models/latent_upscale_models`. Choose an output size and keep the default refinement prompt, edit it or select **Use current prompt**. The second pass has its own sampler, steps, denoise, seed and optional LoRAs. **Keep audio** uses the first pass soundtrack.
- **Derope** is an experimental alternative for fast motion. It requires the Motion Lab nodes in [ComfyUI-MAINodes](https://github.com/matlowai/ComfyUI-MAINodes). It stretches selected motion for a new pass, restores the original timing and keeps the original soundtrack. Start at the original resolution to limit memory use.
- **RIFE** uses ComfyUI Frame Interpolation’s RIFE VFI node with `rife49.pth`. It can run alone or after either pass. The node may download the weights on first use. Try 48 fps first. At 60 fps Arcshift samples at 120 fps and keeps every other frame, increasing memory use.

The timeline tracks the last 256 approved H3 clips with continuation state. Keep the saved states in `comfy_nodes/arcshift_workflows/h3_states`, the model files and any REF2VA inputs available. Keep the individual MP4 files for preview. Restart ComfyUI through Arcshift after updating the bundled nodes.

## Video Edit

1. Drop a video of up to 256 MB into **Video Edit** or choose **Send to → Video Edit** on a video preview. Try a short shot with one visible person first.
2. Leave **Character Swap** selected. Attach a portrait or pick a saved character. Video Edit uses the first identity photo. You can also choose **Use in Video Edit** in Character Swap.
3. Drag the handles on the filmstrip or enter **Start** and **End** in seconds. Drag the middle to move a selection, press play to preview it, or use **Select all** for the whole video. Arrow keys move a focused handle by 0.1 seconds, or by 1 second with Shift. Clips up to 15 seconds start fully selected. Longer videos start with a 6-second sample. Longer selections need more memory.
   Try 3–6 seconds at 480p and 20 steps. **Sparse ratio** starts at 0.85 with PlagueKind Nodes. Set it to 0 for dense attention.
4. Choose **Edit video**. Review the result, then approve it to save the MP4 or discard it. The output covers just the selected interval. H3 renders at 24 fps and may trim a fraction of a second. The assembled clip uses the source soundtrack or silence.

**Segments.** The filmstrip selects the footage to edit. **Advanced → Segments → Maximum length** limits each H3 pass to 15 seconds by default. Choose 12, 10, 8 or 6 seconds for lower peak memory. H3 rounds down to compatible frame counts and can split at cuts. A 15-second limit fits up to 345 frames at 24 fps. Longer passes reduce overlap but may take more time per step.

If ComfyUI reports a GPU memory failure during rendering, Arcshift retries the edit from the beginning with a smaller segment size, down to 6 seconds. It skips sizes that would process the same number of frames. The retry keeps the original seed, resolution, LoRAs and selection. The queue entry stays the same. You can cancel it as usual.

**Generation time.** Expand **Generation** under the preview when the edit is ready. Times include repeated segments and stop before review. H3 startup includes the first sampling step. Earlier attempts and the wait for a retry appear separately. Tracking previews run as separate jobs.

**Descriptions and memory.** ComfyUI keeps up to 128 Qwen descriptions in memory, keyed by the visual model name, instructions, frame contents and token limit. Restart ComfyUI after replacing model files under the same name. Video Edit releases the text encoder before sampling and H3 before decoding.

**LoRAs.** Add compatible H3 LoRAs in the LoRAs tab. Video Edit shares the H3 Video folder and saved LoRA presets with Video Generation. The active stack stays separate. Adjust steps manually when using a speed LoRA. The stack applies to the whole edit.

**Tracking speed.** SAM follows subjects on every frame. **Balanced** checks for new detections every 4 frames. Try **Fast** (every 8 frames) for steady shots, **Quality** (every 2 frames) or **Maximum** (every frame) for quick entrances and cuts. Painted masks skip text detection, so the speed control is hidden.

**Reuse tracking.** Preview and render share the same tracking across overlapping H3 segments. You can change portraits, instructions, LoRAs, seed, mask margin and output resolution without repeating SAM. Changing the video, range, detection target, painted mask, SAM model or speed changes the tracking input. Choose **Recalculate** to force another pass. ComfyUI holds up to six sets of compressed masks in RAM (512 MiB total) until eviction or restart.

**Groups.** By default, the largest person is replaced. Choose **Find people** for a numbered preview. Assign the attached portrait or a saved character to each number, up to four distinct identities. Leave other people on **Keep original**. Check the numbers after cuts, as the same person may have multiple tracks. Changing the clip, speed or tracking model clears the assignments.

**Object Edit, Remove and Background.** Name the target in English and choose **Preview tracking**. Click one object in the video to isolate it. Click additional objects to include them, or any selected object to exclude it. The numbered buttons also work for overlapping objects. Use **All** to reset. For Background, select the objects you want to keep. Describe the result or supply a reference picture. Remove can fill the gap automatically.

The selection follows each object across frames. Use the slider to find a clear frame, or expand the video for small objects. **Close preview** keeps your selection. Reopen it with **Show preview** to make changes without running SAM again. If tracking has expired, use **Recalculate**. For a hand-drawn selection, use **Paint first frame** instead. Painted masks and object selections last for this editing session.

**Mask margin.** In Object Edit and Remove, adjust the slider while the tracking preview is open. Cyan shows the added margin and lighter shading shows movement in nearby frames. H3 can extend the mask beyond this preview. Selecting individual objects requires cached tracking. If the masks exceed the 512 MiB limit, try a shorter range.

**Keep original detail** is on by default in Object Edit. **H3 resolution** sets the size of the generated edit. Arcshift blends the area H3 sampled into the original frames at source size, with a soft edge. Turn this off to use the full H3 render.

- **Protect faces** preserves detected faces where the edit overlaps them. It requires InsightFace and ONNX Runtime in ComfyUI's Python environment, plus `det_10g.onnx` and `2d106det.onnx` in `~/.insightface/models/buffalo_l/`.
- **Upscale masked area** uses NVIDIA RTX VSR on the edited region when H3 renders below source resolution. It requires the NVIDIA RTX nodes and a compatible GPU.

Video Edit keeps separate instructions, targets and reference pictures for each mode. The source clip stays shared. Remove ignores pasted reference images and explains why.

**From Picture** takes the person and setting from a reference picture and uses the video for motion. This regenerates the full frame and can change other details.

**Setup.** Choose **Edit videos** in the setup wizard. Start Arcshift with ComfyUI to load the bundled nodes. Check **Advanced** for the H3 [REF2VA model](https://huggingface.co/Comfy-Org/MiniMax-H3/blob/main/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors), H3 text encoder, video and audio VAEs, vision model and [SAM 3.1 checkpoint](https://huggingface.co/Comfy-Org/sam3.1/blob/main/checkpoints/sam3.1_multiplex_fp16.safetensors). Follow the package instructions for [Video Helper Suite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite), [H3 One-Click Swap](https://github.com/D3voz/comfyui-h3-oneclick-swap), [MiniMax H3 Context Loop](https://github.com/ethanfel/ComfyUI-MiniMaxH3-Context-Loop) and [Fantastic MiniMax H3 Prompt Builder](https://github.com/Adudeguyman/ComfyUI-Fantastic-MiniMaxH3-PromptBuilder). Restart ComfyUI after installing nodes, then run **Check nodes**. The workflow adapts [OpenJutsu](https://github.com/D3voz/openjutsu) under its [MIT license](../workflows/OpenJutsu-LICENSE.txt).

**Disk usage.** Context Loop keeps intermediate segments, checkpoints and the assembled edit in `ComfyUI/output/h3_chains` even if you discard the review. The separate approved file uses the `VideoEdit` prefix by default.

## Post Processing

**Replace original** appears once a file is attached and starts off. For a local PNG, JPEG, WebP or MP4, turn it on for one job and grant write access to the original file. Keep the tab open through approval and saving. You must approve the result manually even when Auto approve is on. Arcshift checks that the original is unchanged before replacing it and keeps a separate output copy. JPEG and WebP replacements are re-encoded in their original format. Browsers without local write access can still save the output copy.

**Post Processing** keeps separate image and video sources in `User/drafts/`. Switch between them in Input, choose or drop a file, or paste an image. In Settings, enable any combination of effects. Use the chevron on each row to show or hide its controls. A job captures the current source and applies the enabled effects from top to bottom in one ComfyUI workflow, with one preview and approval for the final result. Video supports Enhance audio, Upscale, Deflicker, Frame Interpolation, Motion Blur, Color Suite, Film Grain, Low quality, Watermark, Start & end and Optimize. Switching media keeps the settings for both types and skips incompatible effects. **Reset settings** resets the current medium and shared effects while preserving settings exclusive to the other medium. Choose **Undo reset** before making another change to restore the previous settings. Settings are independent from generation and editing. Outputs use the shared queue, completion sound, approval and discard controls. Video previews preload playback data when selected and support seeking; approvals resume after a reload. Switching jobs unloads the previous video, and the media proxy cancels upstream transfers as soon as the browser abandons them. Status polling preserves the active player. Approved images save as PNG and videos as H.264 MP4 with the `PostProcessing` prefix in ComfyUI's default output directory. Both video panels send SaveVideo's dynamic format inputs as flat API keys (`format`, `format.codec`, `format.codec.encoding` and, when re-encoding, `format.codec.encoding.crf`).

- **Enhance audio** uses [ClearVoice and MMAudio](#enhance-audio) on a video with sound. Choose Dialogue or Follow action and set the background level. Set it to zero for speech only. Use this effect alone or combine it with visual effects before approval.
- **Upscale** remembers the image and video engines separately. The slider previews the final dimensions from ×1 to ×4 in 0.25 steps (default ×2). Both video engines pass the source audio, frame rate, bit depth and color space to the video assembly step.
  - **SeedVR2** is the default for images and video. It uses a 7B sharp DiT, tiled VAE, CPU offloading and Lab color correction. The short edge rounds to even pixels and the longest edge is capped at 16,384 px. Advanced controls include models, device, block swapping, VAE tile size and overlap, and noise. Video uses batches of 1, 5, 9, 13… frames with optional temporal overlap.
  - **Model Upscaler** lists the models ComfyUI finds in `models/upscale_models`. Select **Realistic** for Nomos8kHAT-L, **Sharp** for UltraSharp V2 or **Natural** for Remacri. Each preset selects its installed file. You can also choose any model directly. Click **Refresh models** after adding a file. Arcshift runs the model at its native scale, resizes the result to the requested dimensions with Lanczos, and restores transparency from the source. The longest output edge is capped at 16,384 px.
  - **NVIDIA RTX VSR** processes video frames on an RTX GPU. Choose Low, Medium, High (default) or Ultra. The node rounds each output dimension to a multiple of eight. SeedVR2 models and settings are unused. The seed appears when you also enable Film Grain or Low quality. For setup, search for [ComfyUI_NVIDIA_RTX_Nodes](https://github.com/Comfy-Org/Nvidia_RTX_Nodes_ComfyUI) in ComfyUI Manager, install it, restart ComfyUI and reload Arcshift.
- **Image Processing** adjusts exposure, brightness, contrast, saturation, vibrance, warmth, tint, highlights, shadows, gamma and sharpness without a model. Neutral settings pass pixels through unchanged. It preserves dimensions and the alpha channel.
- **Photo Finish** applies the same image finish as the generation workflows. It uses their shared look presets and its own finish seed. The source dimensions and alpha channel are preserved.
- **Deflicker** smooths rapid changes in overall brightness within each shot. Lower Strength for scenes with deliberate flashes.
- **Frame Interpolation** uses [ComfyUI Frame Interpolation](https://github.com/Fannovel16/ComfyUI-Frame-Interpolation)'s RIFE VFI and `rife49.pth`. Choose 30, 48 or 60 fps. For H3's 24 fps output, 48 fps doubles the frame count. RIFE works in batches, holds the last frame at detected cuts and keeps the original playback speed. Lower targets are rejected. The last frame may round by a fraction of a frame.
- **Motion Blur** estimates motion between frames and softens moving details along that direction. Start at 180° and lower the shutter angle for sharper action.
- **Color Suite** corrects every frame before Film Grain. Choose a preview frame with the slider and select **Edit color**. Try a preset on the same frame, then tune Light, Color and Toning. **Compare** reveals the original on the left of the draggable divider. The RGB histogram follows your adjustments. Double-click a slider to reset it. **Apply to video** keeps your settings for processing, while **Cancel** discards your edits. The preview uses the source frame alone. It does not include other effects or trim the clip.
- **Film Grain** adds a different monochrome pattern to each frame. Lock the shared seed to repeat it.
- **Low quality** adapts `LOW QUALITY.json`. The three starting looks are Social Media Repost, Old phone and Heavily reposted, with strength, blur, blockiness and noise sliders. Video also exposes motion smearing and preserves its audio and frame rate. The same H.264 compression effect is available for still images while keeping their alpha. Strength 0 bypasses the effect; exporting video still performs the final H.264 encode.
- **Watermark** works on images and videos. Choose or drop a logo, select one of nine positions and set its width as a percentage of the frame. **Offset toward center** moves the logo from that position (0%) to the center (100%). The input preview shows the placement. Transparent PNGs retain their transparency. The logo fits within the frame.
- **Start & end** opens with a one-second fade from black and closes with a one-second fade to black when enabled. Choose **Off**, **Black**, **Blur** or **Both** separately for each end. Set how many seconds the transition lasts (0.1–30) and adjust each intensity (1–100%). Blur starts out of focus and clears, or gradually blurs the ending. If the transitions overlap, Arcshift shortens them proportionally to fit. Transitions include the watermark and leave the audio and clip length unchanged.
- **Optimize** reduces the size of an H.264 MP4 without lowering the output resolution or frame rate. Use it alone or after other effects. Start with **Quality** (CRF 16) for fine detail, **Balanced** (20) for sharing or **Compact** (24) for the smallest file. All three use lossy compression. Compare the source and preview sizes before approving, especially with clips that are already compressed. Arcshift saves the reviewed streams without encoding them again. Metadata can change the final file size slightly. With Optimize as the only effect, **Replace original** keeps your original if the saved copy is the same size or larger.

The bundled video node uses OpenCV for motion and brightness analysis. Standard 8-bit MP4 clips with AAC or no audio can be processed sequentially. Upscaling, Low quality and other input formats may require the full clip in memory. Preview edits before saving, especially near fast cuts.

Post Processing applies image, video and downgrade effects with nodes included in `comfy_nodes/arcshift_workflows`. Arcshift offers SeedVR2 setup when that engine is selected and its package is missing. After updating Arcshift, load the bundled nodes by restarting ComfyUI through the Arcshift launcher. SeedVR2 may download a selected model if it is not already installed, following that node's own behavior.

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
