---
name: Arcshift
theme: Midnight
colors:
  workspace: '#040506'
  surface: '#07080A'
  raised: '#111214'
  input: '#111214'
  monitor: '#060607'
  text: '#F5F5F6'
  muted: '#9C9C9D'
  primary-fill: '#E6E6E6'
  primary-ink: '#454647'
  brand: '#FF705F'
  brand-tint: '#452622'
  focus: '#FFFFFF'
typography:
  display: Inter, system-ui, Segoe UI
  body: Inter, system-ui, Segoe UI
  metadata: Geist Mono, Cascadia Mono, Consolas, monospace
spacing: 4px
radii:
  field: 8px
  panel: 16px
---

## Overview

Arcshift is a local image and video workstation. Give the result the most space and keep the controls and queue close to it. The brand mark is a coral A made from a rounded arch and a short curved stroke displaced forward.

Midnight pairs a near-black canvas with coral branding and neutral action buttons. Use translucent graphite for the navigation bar and light reflections on panel chrome and dialogs. Keep the viewport itself neutral so it can display images and footage at their original contrast.

Let a broad, cool-gray reflection follow the mouse over the navigation bar and columns. Catch it on a fine line along the upper edge of the navigation bar. Fade the reflection between surfaces and keep it behind controls and media. Respect reduced motion, reduced transparency and forced colors.

## Colors

Use near-black for the canvas, slightly raised dark surfaces for panels, and neutral charcoal behind media to preserve its color context. Use coral for the Arcshift mark, restrained Enhance accents and the shutdown control. Use mist gray for the primary action, and neutral raised surfaces and white text for selected tabs. Connection, warning and failure states have their own restrained colors and include text.

Use muted line icons beside panel and section titles, matching the Preview frame icon.

Light uses warm off-white chrome, dark graphite text and restrained coral accents. Retrowave uses near-black warm surfaces, ember-orange highlights and soft red reflections. Keep their panel geometry, typography, controls and interaction patterns identical to Midnight. Preserve a neutral backdrop for media. Apply Retrowave's horizontal scanlines sparingly to the welcome artwork.

## Typography

Use Inter for headings and controls when installed, with system UI fallbacks. Use Geist Mono with a local monospace fallback for compact technical readouts such as dimensions and elapsed time. Set changing numbers in tabular figures. Use sentence case for labels.

## Layout

Keep Image Generation, Image Edit, Image 2 Image, Character, Video Generation, Video Edit and Post Processing in the glass top bar. Place the workflow beside each title with a graphite glass finish and a layers icon. Use a native selector with a check beside the active option where several workflows are available. Offer Krea 2 and MiniMax H3 Image in Image Generation. Offer Klein 9B, MiniMax H3 Image and Qwen Image 2.1 in Image Edit. The top-level tab sets the H3 Image mode. Use fixed labels for Krea 2 in Image 2 Image, MiniMax H3 in Video Generation and Video Edit, and Image & Video in Post Processing.

Put global Settings between the ComfyUI status and power options. Use an icon-labelled section rail, a scrollable active panel, and fixed save actions. Ease the dialog and its backdrop in and out. Slide the selection indicator along the rail and fade in the new panel with a short shift in the direction of navigation. Preview themes while choosing and commit changes on save. Keep model downloads alongside their source and progress.

Put Remember prompts and Remember media in General as independent switches. Start both on and inherit the former combined preference on upgrade. Explain what each switch clears when turned off. Keep Save output metadata underneath and start it on.

Put Startup workspace at the top of General. Default to Image Generation and offer each visible workspace plus Last used. Restore its workflow from the home address. Open direct links at their destination. Keep Generate shortcut on by default and show the shortcut key under the primary action when enabled.

In Appearance, put Reduce animations below the theme previews. Follow system preferences unless the user requests less motion. Show Visible workspaces as a labelled checkbox group with all seven tabs selected by default. Keep at least one visible. Reveal a hidden tab temporarily when opened through a direct link, Send to or Reuse settings.

Group Simplify queue, Recent saves limit, Sound and Desktop notifications in Queue & notifications. Keep Sound synchronized with Preview. Start notifications off and request browser permission only when saving an explicit opt-in. Show permission problems in the same section. Place Free VRAM between the connection and hardware details in ComfyUI. Offer Off, After queue and idle delays of 5, 15 and 30 minutes in one selector. Start with Off.

On desktop, put the primary input first, then Settings, Preview and Queue. Prompt-driven workflows use a Prompt editor. Post Processing uses an Input column with file controls and a source preview, alongside an always-visible Settings column. Keep the primary action at the foot of the first column. Widening the prompt takes width from Settings and preserves the Preview and Queue geometry. When Settings has tabs, show one panel at a time and support keyboard navigation.

In Advanced, put Models first. Show the base model, text encoder and applicable image, video or audio VAEs directly. Group the remaining controls by purpose and give reset its own visible action.

In Image Edit, place the shared source image and each workflow's references below a compact, resizable prompt. Put Paste beside the source heading. Use a bordered reference disclosure with a recognizable icon and an attachment status or count. Give H3 references their picture numbers and label Qwen images with their prompt tags, from `<image1>` for the source. Place Empty image reference under Canvas in the H3 Image Generation settings. Keep the prompt and primary action visible while the image controls scroll independently.

In Image 2 Image, show Image Library or the direct source attachment below the prompt in the left column. Start with Image Library off. Group the folder selector with Paste image, Open folder and Refresh above the library. Use a stepped density slider and show the selected source with a check on its thumbnail. Keep filenames in one line.

In Character, show Photo Remix with Krea 2 and Character Swap with MiniMax H3 Image as two selectable service cards alongside the title. Keep the input, Settings, Preview and Queue columns in both services. Put the Image Library switch below the prompt in the left column. Start with it off. When enabled, show the shared gallery in place of Primary image in Photo Remix or Pose image in Character Swap. Use the selected image as that input.

Give both Character services the shared LoRAs tab for additional LoRAs. Keep their stacks and presets independent and apply them after the workflow's required LoRA. Show model strength for Character Swap.

In Photo Remix, place a character summary with its round cover, name and current LoRA above the optional prompt, then show the primary image with Paste beside its heading. Open the saved library as a grid of round covers, with a clear way to create a character. Require a saved character and primary image for generation. In the editor, pair the adjustable cover crop with the name, searchable LoRA selector, optional trigger word and weight in Profile. Apply the saved trigger word to the Photo Remix prompt. When the prompt is blank, use the trigger word followed by the saved traits, separated by commas. Let users drag or use arrow keys to position the crop and zoom to frame it. Give optional appearance traits their own tab, with removable chips saved with the character. Keep the editor footer visible while switching sections. Keep denoise, sampling and seed visible in Settings.

Put Canvas between Source and Sampling in Photo Remix. Use the shared segmented control with Fast (0.5 MP), Balanced (1 MP) and High (2 MP) as resolution limits. Start with Balanced and show the effective output dimensions below the selector. Preserve the primary image's aspect ratio and retain the dimensions of photos that fit the limit. Keep the original in the draft and cap the working copy at the selected megapixels and 2048 px on the longest side before upload. Use the resulting canvas in both generation modes.

In Photo Remix Settings, put the description controls in Source and Denoise in Sampling. Start with Describe image off. When it is active, show Use image in Krea 2, the vision model with a refresh action, and switches for the details to describe. Start with image use, Clothing, Pose and Environment enabled, and Appearance off. Environment covers the location, surroundings and lighting. In description mode, place the written direction before the generated description in the Krea prompt. Use the saved traits in that position when the prompt is blank. Show Denoise while Krea 2 uses the image and keep its last value when hidden. Keep Denoise in Settings for Image 2 Image as well.

In Character Swap, put the selected character above the optional prompt and the pose image, with up to four optional references for clothing, objects or details below the pose. Show the reference count beside the heading. Use a separate library that saves a name, an optional avatar and two to six ordered identity photos per character. Use the avatar in the summary and library cards. Reuse the circular avatar editor from Photo Remix, with zoom, drag and arrow keys to frame it. Give the identity gallery one large drop area and a keyboard-accessible file picker that accepts up to six photos at once. Place a Mosaic and Individual selector below the gallery in the character editor. Start with Mosaic and save the mode with the character. Explain each choice in a short hover and focus card. Use the pose as Picture 1. Place the reusable mosaic or the ordered individual photos next, followed by the optional references. Show the assigned picture numbers beside the corresponding inputs.

Keep one library card per character. Below the character summary, use a native Preset selector with Original first. Let people add, edit and delete named photo sets in the same editor. Each has its own avatar, ordered identity photos and photo mode. Show the selected avatar, count and picture numbers. In Video Generation with individual photos, offer the first photo as an optional first frame. Keep a manually attached frame available when the switch is turned off.

Require a pose image and a saved character to run Character Swap. Keep the original pose photo in the draft and cap the working copy at 2048 px on the longest side before upload. Always load the Character Swap LoRA at strength 1. Instruct the model to replace the whole person while preserving the original pose, scene and outfit unless requested otherwise. Append any written direction. Show Canvas, an Expand prompt switch and Seed in Settings. Use four visible megapixel segments for 2, 4, 8 and 16 MP, with 16 MP selected by default and the shared animated indicator. Size the output using the aspect ratio of the pose image. Start with Expand prompt off and use the local prompt upsampler when it is on. In the Swap and Photo Remix editors, place Delete on the left and group Cancel and Save on the right.

Use the Standard and Director segments only in Video Generation, next to MiniMax H3. Keep the same prompt, media, model settings and queue across views. Both views support Image, Text and References. Show the optional ending frame under the first frame and keep reference tags beside the media they identify.

In Video Edit, put the editing mode and video input above the character, picture or object controls. Start with automatic Character Swap. Keep Clip, Tracking and Sampling together in Settings. Show numbered assignments after Find people. Use Preview for the source or tracking video when no result is selected. Keep the original accessible in Input during review.

Place the Identity only switch under each reference photo. Give each video reference its own Fast, Balanced, Quality and Native segments and a Use soundtrack switch. Explain the reference size beside these controls and keep the output resolution independent.

Put Templates beside Prompt in both video views. Use the same editor for continuations with the placeholder What happens next? Scope the list and favorites to the active mode. Preview the text and missing references on hover or keyboard focus. Apply only on selection and keep Undo close to the edited field.

In Director, place timing and take controls below the prompt. Span the horizontal timeline across Prompt, Preview and Settings, with approved clip thumbnails, durations, the selected cut, playback, import and render. Put the Continue video switch below the prompt. When enabled, identify the approved source, change the primary action to Continue and show the transition method and previous frames in Settings. Reuse Timing, Seed, LoRAs and Enhance. Keep continuation controls exclusive to Director. Keep Standard as the initial view.

Group reference photos in a responsive grid with the prompt tag and a visible remove button above each thumbnail. Keep video and audio controls full width. Use three segments for Takes. Show each clip’s start time and duration and keep Clear timeline reversible. Keep LoRA sections visible in Sequence Builder, Continue video and Finish clip. Show strength sliders and make it clear which settings come from the global stack or the previous clip.

Use the shared resolution dialog for canvas presets. Open on the current orientation and show proportion previews, dimensions and megapixels. Pair manual width and height with a swap button. Keep aspect ratios and proportional upscales specific to their workflows.

Use the shared three-way selector for Fast, Balanced and Quality under Performance. Show the effective settings and clear the selection for custom values. In Director, keep Dialogue beside the prompt and Finish clip on the selected timeline shot. Use sliders with visible values for time, steps and strength. Offer proportional sizes before custom dimensions. Show generation timings on demand.

## Shapes

Define workspace panels with a hairline border and a slight inset highlight. Recess text fields into the surrounding surface and give keyboard shortcuts the relief of a small key. Use modest rounding for fields. Center the small monochrome Arcshift mark and the line No result yet in the empty monitor. Use the same composition for every workflow and size. Give it a faint glow and a short entrance fade.

## Components

When Arcshift needs a ComfyUI installation, show a wide welcome screen over a dark backdrop. Lay the coral Arcshift mark flush on the top plate of two offset optical planes. Pair the artwork and step indicators with a single graphite setup panel. Keep Find automatically beside the editable folder path and offer a selector when discovery finds multiple folders. Show feedback beside the path, sweep a light across the artwork during search and slide the two pieces into alignment along the top plate during startup. Keep Save and start prominent, with the installation guide below it. Continue to System check when ComfyUI is ready. Reveal detected hardware values in sequence, with the GPU and VRAM first.

Ask what the user wants to do with six selectable activities. Combine their workflows on one Models & nodes screen. Use one switch per workflow, select one recommended file for each required setting and keep individual file checkboxes. Krea 2 needs only one of its two checkpoints. Show file sizes, source dates, links, detection state and download progress. Count shared files once in the pending total. Flag insufficient disk space before downloading. Only mark a workflow ready when ComfyUI recognizes all required models and nodes. Offer Set up later when requirements are missing. Group optional nodes by feature on the following screen and keep the LM Studio check optional.

Keep global LoRA search on by default and reveal the five model folder fields only when the user turns it off. Show the common folder root once and offer suggestions from the local catalog. Continue to Inputs & outputs with the global default or with individually empty folder fields. Skip LoRA folders when the only activity is Post Processing.

Show the configured ComfyUI input and output paths with an Open action on each row. Keep per-tab customization folded until requested. Show a single tab's folder and prefix fields with a live filename example. Give the Image 2 Image gallery a separate folder field and explain how its subfolders and clipboard destination work. Inherit the configured paths when the fields are empty.

In Theme, show Midnight, Light and Retrowave with small previews of the same workspace composition. Select Midnight initially and preview the active radio option on the entire interface. Save the choice when the user opens the workspace. End with a summary of ready and incomplete workspaces. Offer a way back to requirements and select a ready workspace by default, respecting explicit links. Allow users to reopen setup from General settings and leave it without resetting preferences.

List node requirements alongside model files during onboarding. Show the source and version beside each external package and offer installation for missing packages. Show node check failures on the affected model card and validate the selected workflows before moving forward. Open video with Low VRAM off when KJNodes is unavailable and offer its setup when activated. When a workflow is missing a required model or node, dim and softly blur the working columns and present a single setup action in the center. Keep the workspace switcher and queue available. Show missing files and nodes with their sources and recheck after installation. Keep optional requirements accessible from the workspace. Lift the cover when the workflow is ready.

Use native fields and dialogs. Show modes within a workflow as radio segments, pair the Steps slider with an editable numeric field, and show canvas orientation beside sizing controls. Keep LoRA model and CLIP weights separately labelled. Keep the queue visible and place the global Auto approve switch in its sticky header. Start with it off and apply it to new images and videos across all workspaces. Require manual review when replacing an original. Keep Sequence Builder’s independent review setting. Give queue jobs compact list rows with a workflow icon, a one-line job title above its status, and a separate cancel button. Use a subtle inset rule for the selected job and expose its workflow and full title on hover and to assistive technology. Show actual media dimensions and review actions by the preview.

During startup, show the two Arcshift strokes sliding into alignment on a full-screen cover. Show the current connection or workspace loading state beneath the mark. Fade the cover away once the workspace and queue are ready. Hand off directly to onboarding when setup is required.

Slide a shared selection indicator between top-level tabs, inspector tabs, mode segments, and mask tools. Match the size and position of the active control as it moves. When the title changes, hold its common opening letters in place and stagger a short roll of the changing letters. Ease the width so the workflow selector follows the title. When switching workspaces, fade out the previous input and settings, show subtle skeletons while loading, and fade in the new controls. Give the skeletons a soft sweep of cool light while loading. Preview and Queue keep the selected job and their layout. For inspector tabs, fade and shift the incoming controls in the direction of navigation. Keep transitions brief and interruptible. Give buttons a shallow press and switches a short, spring-like travel. Keep keyboard focus visible, respect reduced motion and reserve animation for feedback.

Use a brief glow when a switch turns on or a selection changes. On opening a dialog, let a faint highlight pass across its edge. Keep feedback local to the chosen control or the resulting row.

When the primary action changes state, give its label a short upward fade and bring in its icon with a small turn. Use a spinner while the app prepares or queues the job. Show a brief Added to queue confirmation with a check, then show Add to queue while Arcshift has active jobs.

Place Recent saves below the active queue. Show the thumbnail, title and effective seed in one preview control. Put a separate Reuse settings button at the right of each row. Keep its icon and accessible name at narrow widths. Show a short check on the button and announce the destination workflow when the settings load. Keep recent saves outside the active count, and let Simplify queue hide the section.

Keep the Preview heading short, with elapsed time and dimensions beside it. Show the current processing stage in the empty viewport while a job runs. Fade in a patterned field behind the stage badge. Generate its spacing, shapes, and overlapping light paths from the job ID so each job has its own composition. Fade the field toward the edges and respect reduced motion. Keep waiting jobs quiet and distinguish their queue position from measured steps in the current stage. Keep the result visible while it saves or is discarded. Keep Send to available for the selected saved result while other jobs advance in Queue. Confirm saving in the queue when another job is selected.

Show Compare beside Sound for Image Edit and for image results in Post Processing. Compare the result with the source attached to that job during approval and after saving. Start with it on, align its divider and overlays to the image, and keep the split position when opening the large viewer. Open the viewer from the image itself. Tint saved results softly green and discarded results softly coral.

Give the exact LoRA editor short keyboard guidance and a readable invalid range. Confirm the applied value in its own row.

Show a small tag icon beside applied LoRAs with saved trigger words. On hover or keyboard focus, show the phrases in their saved order. Let users copy a single phrase or the full list and confirm the copy inside the card.

Use the shared LoRA dialog in every workflow, including the character editor and Director. Keep search above a responsive grid of covers, names and folders. Apply the workflow’s folder scope before sorting favorites first. Select a LoRA from its card and keep Favorite, Manage and Open source separate. Let users paste a cover and edit the source URL in Manage. Show the file path before permanent deletion and focus Cancel.

In Sequence Builder, place an Enhance switch beside the prompt settings. In Continue video, use the regular Enhance tab. Start from the active video mode’s Enhance preference and reuse its model and preset. Apply changes to pending clips or the current continuation without changing the workspace preference.

Separate distinct settings with a visible divider, a short heading, and consistent padding. Give settings groups a disclosure beside their heading. Keep expanded settings open initially and expand optional groups on activation. Allow active groups to fold while their settings remain in effect. Give Enhance its own inspector tab where the workflow supports prompt enhancement. Put model selection, temperature, and preset actions in its main view. Group connection, generation limits, seed and unloading options together. Use the same Photo Finish presets and grouped tone, texture, and seed controls in image workflows and Post Processing.

Give RefMod an independent switch and keep the chosen reference available while it is off. Group library actions below the reference controls. Use a photo grid and a fixed action footer in the creation dialog. Name the selected item in the permanent deletion dialog and give Cancel initial focus.

In Post Processing, put icon-labelled Image and Video segments above the source controls. Keep the upload hint inside the empty drop area. Once a file is attached, show its name and dimensions or file size below the preview. Give Replace original a separate row above the process button. Show effects compatible with the selected medium in execution order. Offer Enhance audio first for video. Review the enhanced result before saving unless Auto approve is on. When the medium changes, expand or collapse the image-only rows with a short fade. Each row has an independent switch and a disclosure for its controls. Place the labelled Reset settings action in the Effects header. Keep the other medium’s exclusive settings and offer Undo reset.

Show the mask selection action and its status together. Keep Margin and Feather visible in the expanded Mask settings. Center the mask editor around the image, group paint and view controls, and keep Cancel and Use mask together just below the image.

Offer Shut down and Restart in the power dialog and explain their effect on running and queued jobs. Give Cancel initial focus. Animate the power glyph while stopping, use a distinct rotation while restarting, and show the outcome in the dialog.

## Interaction details

- Keep visible keyboard focus, readable labels and comfortable targets.
- Mark modified numeric fields and selectors with a muted leading border. Expose the default as a tooltip and accessible description.
- Keep the generation shortcut visible in each workspace and show missing inputs next to the action.
- On sliders, mark keyboard focus on the thumb. Keep the track clear during pointer interaction.
- Give each LoRA strength a slider and an exact value. Let the thumb move continuously under the pointer and snap to a 0.05 step on release. Double-click the value or activate it with the keyboard to edit it in place.
- Use a dice icon beside seed switches. After a randomized job enters the queue, show the seed it used so it can be reused with the switch off.
- Keep real media centered and fit to the monitor, including portrait media and native video controls.
- Use useful empty-state copy and keep decorative graphics outside the result itself.
