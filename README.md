<p align="center">
  <img src="docs/media/banner.svg" width="1280" alt="Arcshift. A Windows frontend for ComfyUI.">
</p>

Arcshift is a **frontend for ComfyUI on Windows**. It runs in your browser and connects to your local ComfyUI installation. Generate an image, send it straight to the editor, or use it as the first frame of a video. A shared queue lets you review each result before you save it.

<p align="center">
  <strong><a href="https://github.com/xry1ch/Arcshift/archive/refs/heads/main.zip">Download ZIP</a></strong>
  · <a href="#quick-start">Quick start</a>
  · <a href="#workspaces">Workspaces</a>
  · <a href="#video-optimizations">Video optimizations</a>
  · <a href="docs/guide.md">User guide</a>
</p>

[![Arcshift showing a Krea 2 image ready for approval and another job in the queue](docs/media/workspace.webp)](docs/media/workspace.webp)

*The Krea 2 workspace in the Midnight theme. [Demo photo: NASA Earth Observatory](https://science.nasa.gov/earth/earth-observatory/alpenglow-bathes-himalayas-in-gold/).*

## Quick start

**You’ll need:** Windows, [Node.js 22.4 or later](https://nodejs.org/en/download), and [ComfyUI Portable](https://docs.comfy.org/installation/comfyui_portable_windows). Disk space and VRAM depend on the models you choose.

1. [Download the ZIP](https://github.com/xry1ch/Arcshift/archive/refs/heads/main.zip), extract it, and double-click **Start Arcshift.bat**.
2. Let Arcshift find your ComfyUI Portable folder, or select it yourself.
3. Choose one workspace to start with. The setup wizard checks what’s already installed and shows the size and source of each missing model or node before you select what to download.
4. Keep your existing ComfyUI folders and click **Open workspace**. You can set different folders and add more workflows later.

Arcshift opens at `http://127.0.0.1:3001` by default. On later launches, it starts or reuses your configured ComfyUI instance.

## From prompt to saved result

[![Arcshift workflow: compose, queue, review, save and reuse](docs/media/workflow.svg)](docs/media/workflow.svg)

1. **Queue.** Write a prompt or add media, then submit it to ComfyUI from the workspace.
2. **Review.** Approve the result to save it, or discard it. Use **Compare** in Image Edit or image Post Processing to see what changed. Image jobs can opt into **Auto approve**; video jobs are always reviewed manually.
3. **Keep working.** Use **Send to** to open a result in another workspace, or **Animate** to start a video from that frame. **Recent saves** brings back a saved image’s workflow settings and its actual seed.

## Workspaces

| Workspace | What you can do | Models |
| --- | --- | --- |
| **Image Generation** | Generate from a prompt and tune canvas size, sampling, seed and LoRAs. | Krea 2, MiniMax H3 Image |
| **Image Edit** | Edit with reference images or restrict the edit to a mask in Klein. | FLUX.2 Klein 9B, MiniMax H3 Image, Qwen Image 2.1 |
| **Image 2 Image** | Make variations from an existing image. Denoise controls how far they stray from the source. | Krea 2 |
| **Character** | Remix a saved LoRA character or place a saved identity into a new pose. | Krea 2 (Photo Remix), MiniMax H3 Image (Character Swap) |
| **Video Generation** | Generate video with audio from text, first and last frames, or media references. Continue approved clips and render a sequence. | MiniMax H3 Video |
| **Post Processing** | Upscale images or video, or apply color, finish and compression effects. | SeedVR2 for upscaling |

## Video Generation

Start in **Standard**. Choose **Image**, **Text** or **References** in Input. References requires a MiniMax H3 model with REF2VA support. Arcshift can identify named REF2VA checkpoints and also offers custom H3 video models whose capabilities you can verify. Click a tag to insert it into the prompt. Soundtracks selected on video references take the first audio numbers.

Open **Templates** beside **Prompt** in either view, or beside **What happens next?** when continuing a clip. Hover over a name or use the arrow keys to preview the text and check which media it needs. Select a template to replace the prompt, then edit it freely. **Undo** or Ctrl+Z restores the previous prompt before your next edit. Selecting a template leaves the generation settings and media unchanged.

Use the star to pin a favorite or **Save current** to name your own prompt. Arcshift saves these choices locally for each mode in the workspace, independently of automatic draft saving. To extend the built-in collection, edit [video-templates.json](public/video-templates.json) and reload the page.

Use the original video file for references and timeline imports. Arcshift samples the selected interval at 24 fps and resizes each frame as it reads it. References follow the H3 canvas and duration limits. Imports use the chosen output size and center crop. The source file stays unchanged.

- **Identity only** is off by default. Turn it on for a photo to let SAM3 isolate the largest detected person, crop around them and replace the background with neutral gray before H3 sees it. The thumbnail keeps showing your original. This includes clothing and pose. Use a photo of one person for best results. If SAM3 finds nobody, choose a clearer photo or switch it off.
- **Reference quality** sets the short edge of each video guide up to 320 px (Fast), 448 px (Balanced), 576 px (Quality) or H3's standard 768 px (Native, the default). Smaller sizes save memory at the cost of fine detail. The output size, duration and soundtrack settings stay the same. Drafts and continuations retain both reference options.

For a person replacement, try **Identity only** on the portrait and **Balanced** on the clip. Try a prompt like `Replace the person in <Video 1> with the person from <Picture 1>. Follow the movements and camera of <Video 1> and preserve its background and lighting.` H3 regenerates the scene, so details may change.

### Video optimizations

Arcshift manages GPU memory throughout video generation while keeping your chosen resolution and sampling settings. By default, it unloads the text encoder before sampling and frees the H3 model before decoding video and audio. You can adjust both switches under **Performance**.

On Windows with CUDA and ComfyUI Dynamic VRAM, Arcshift also keeps memory available during sampling with **Low VRAM** off. For REF2VA video references, it releases the video and audio VAEs before Qwen processes the prompt and visual references, then reloads them for decoding.

The **Fast**, **Balanced** and **Quality** profiles adjust steps, sparse attention and H3 cache for new shots. Continuations inherit the source clip’s settings.

### Director and continuations

Switch to **Director** to insert timed cues, queue up to three takes with seeds 1,000 apart, and work with the timeline. The switch leaves the current draft and queue in place.

**Dialogue** lets you write the line, speaker, language, delivery, action and soundscape. Insert the text into the prompt or choose **Preview voice** to queue a separate 512 × 512 H3 run and download the temporary FLAC. Adding a WAV, MP3 or FLAC voice reference requires REF2VA. Inserting that dialogue switches the draft to References.

1. Approve a generation or use **Import** to select a section of a local video. Import converts the section to 24 fps and passes it through the current H3 VAEs. Review the prepared clip before approving it.
2. Select a thumbnail and choose **Continue video**. Continuing an earlier clip creates an alternate cut. Switch between endings in the **Cut** menu.
3. Use **Native guides** as a baseline. **Lock context** freezes the previous video tokens during sampling. **Blend tail** regenerates part of the overlap. Both experimental methods use the previous audio as a guide. Compare them with the same prompt, context length and seed.
4. **Play all** plays the approved files in order. **Render MP4** decodes the original saved states and encodes the selected cut once. With Blend tail, the render uses the new transition in place of the previous shot’s final frames. At 39 frames of context, this replaces 13 frames and keeps the original audio through the cut.

H3 adds footage in 17-frame increments. The continuation slider shows the closest available duration at 24 fps. For example, 5 seconds with 39 frames of context samples 158 frames and keeps 119. Expand **Generation** under the timeline for elapsed time by phase when progress events were available. Sampler startup includes the first step. Waiting in the queue, approval and final saving are excluded.

### Finish a shot

Select an approved thumbnail and choose **Finish clip**. Review and save the result as a separate MP4. The timeline and future continuations still use the original shot.

- **Latent Upscaler** needs a MiniMax H3 latent upscale model in `models/latent_upscale_models`. Choose an output size and keep the default refinement prompt, edit it or select **Use current prompt**. The second pass has its own sampler, steps, denoise, seed and optional LoRAs. **Keep audio** uses the first pass soundtrack.
- **Derope** is an experimental alternative for fast motion. It requires the Motion Lab nodes in [ComfyUI-MAINodes](https://github.com/matlowai/ComfyUI-MAINodes). It stretches selected motion for a new pass, restores the original timing and keeps the original soundtrack. Start at the original resolution to limit memory use.
- **RIFE** uses ComfyUI Frame Interpolation’s RIFE VFI node with `rife49.pth`. It can run alone or after either pass. The node may download the weights on first use. Try 48 fps first. At 60 fps Arcshift samples at 120 fps and keeps every other frame, increasing memory use.

The timeline tracks the last 256 approved H3 clips with continuation state. Keep the saved states in `comfy_nodes/arcshift_workflows/h3_states`, the model files and any REF2VA inputs available. Keep the individual MP4 files for preview. Restart ComfyUI through Arcshift after updating the bundled nodes.

## Model downloads

You don’t need every model pack. The wizard reuses compatible files in your ComfyUI installation and downloads only the files you select. If you skip a workflow, use **Set up models** or **Set up workflow** to add it later.

- **MiniMax H3 Image and Character Swap** require ComfyUI 0.45.0 or later.
- **MiniMax H3 Video** requires PlagueKind Nodes. KJNodes enables its optional **Low VRAM** mode.
- To download **FLUX.2 Klein 9B** from Hugging Face, accept its model terms and start Arcshift with an authorized `HF_TOKEN`. An existing local copy works directly.
- **LM Studio** is optional for prompt enhancement and image descriptions.

Arcshift bundles its approval and save nodes. The wizard checks for other dependencies and offers to install what’s missing.

[![The Arcshift setup wizard showing model files, sizes and sources](docs/media/onboarding.webp)](docs/media/onboarding.webp)

## Where your files go

When you approve a result, Arcshift saves it to your usual ComfyUI output folder, unless you’ve picked a different folder for that workspace.

Updating Arcshift? Keep the `User/` folder. That’s where your preferences, presets, drafts and character profiles live. Git ignores it.

Previews don’t include workflow metadata. For saved files, you can turn it on or off with **Save output metadata**.

## Development

Run `npm test` from the repository root to test against a simulated ComfyUI backend. See the [implementation and testing notes](docs/guide.md#implementation-and-tests) and the [setup and troubleshooting guide](docs/guide.md#setup).
