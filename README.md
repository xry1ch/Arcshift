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

**Standard** generates video with audio from a prompt or a first frame, with an optional last frame to guide the ending. With a REF2VA-capable MiniMax H3 model, you can also use images, video, and audio as references. For example, pair a portrait with a video to try replacing the person in the shot. Use **Identity only** to isolate the person in the portrait and **Reference quality** to balance detail and VRAM use. Save prompts you reuse as templates.

### Video optimizations

Arcshift frees GPU memory between stages: it unloads the text encoder before sampling and the H3 model before decoding, without lowering your output resolution. Both switches are under **Performance**. **Fast**, **Balanced**, and **Quality** tune new shots; continuations keep the source clip’s settings.

### Director and continuations

Add timed cues, preview dialogue, and queue up to three takes. Continue an approved clip from the timeline, or branch from an earlier shot to try a different ending. Use **Render MP4** to export the selected cut.

### Finish a shot

Upscale an approved clip or smooth motion with **RIFE** frame interpolation. **Finish clip** saves a separate MP4, so the timeline still uses the original shot.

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
