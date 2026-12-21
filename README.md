<div align="center">

![Lampbook](assets/logo.png)<br>
<img src="assets/screenshot1.png" width="49%" alt="Screenshot 1">
<img src="assets/screenshot2.png" width="49%" alt="Screenshot 2">
<br>
<img src="assets/screenshot3.png" width="49%" alt="Screenshot 3">
<img src="assets/screenshot4.png" width="49%" alt="Screenshot 4">

***A local AI roleplay/story engine that provides customizable automated mechanisms for creating new adventures and playing, as easily as possible, with as little slop as possible, in any writing style you want.***

</div>

## Features

- **Ladder System:** Generate settings, characters, premises, and adventures that avoid generic model names and descriptions. Fully customizable, you can make your own ladders or edit the default ones.
- **Automated Anti-Slop:** Analyze model transcripts or manually provide a word/phrase you don't like. The program can detect it and remove it in real time during generation.
- **Character Card Importing:** Lampbook can analyze a SillyTavern style character card, divide its parts, and make all the appropriate Lampbook data without issues.
- **Conjuring (Onboarding):** Just want to get in to the story right away? Use the conjuring option to walk you through everything you need to get started.
- **Creative Library:** Give the model a writing style, mix and match system prompts, probe models for slop patterns, create your own automatic output refinement steps, and more.
- **Beat Variation:** Get completely fresh story directions every time you regenerate by using the "vary beats" option.
- **Automatic Images and Weather:** Detect what's happening in the story and automatically apply weather or generate images for a more immersive experience. Image generation requires a running image server such as ComfyUI.
- **Variables:** Add custom variables that update on their own, optionally use "buckets" to turn raw value ranges into words.
- **Mature Content Options:** Optionally enjoy a more romantic story with mature ladders, beat variation, partner preferences, and mature slop probe. Disabled by default.
- **Custom Tool Calls:** Advanced users can create custom tool calls for the model. Comes with a few built-in tools by default such as dice rolling.
- **Themes and Optional Extras:** Comes with several aesthetic themes that can be extended with small extra side panels by more advanced users.

## How does it work?

A Go server with an embedded vanilla-JS frontend acts as a proxy to your local LLM server. All the data lives in plain JSON files on your disk - settings, premises, characters, transcripts, branches, presets, UI preferences. There is no telemetry, and there's no content delivery network to worry about. The whole program is one binary and one data directory.

## How do I run Lampbook?

Lampbook connects to a local LLM server, such as [llama.cpp](https://github.com/ggml-org/llama.cpp). Make sure it's set up and running before running Lampbook, or you won't be able to use most of Lampbook's features.

1. Download the program file.
2. (Optional) Put it into a folder so you don't accidentally separate it from the data folder later.
3. Run the program. (It will create the data folder if it doesn't already exist.)
4. You're done! Just open the local server link in your browser (http://localhost:8000).

Alternatively, if you want to run the program via the source code, you can download it and run:

```
cd project
go run main.go
```

The app serves on `http://localhost:8000`. Lampbook's port and the LLM server address can be changed in Parameters, or by editing `data/config.json`. LLM host/port changes apply immediately, Lampbook port changes take effect after restarting the app.

## FAQ
Note: Most buttons and features in the program have tooltips, placeholder text, or explanatory hint text that will give you more info.
#### What do I do? How do I play?
When you open Lampbook for the first time, you will see the settings area. You can click on one of the three buttons to get started. Conjuring will take you through the whole thing, start to finish.
#### What are worlds?
Lampbook uses a hierarchy system that consist of settings, premises, and adventures. Premises come from settings, and adventures come from premises. To make an adventure, you need to have a premise. To make a premise, you need to have a setting. The "Worlds" button will bring you to the top of the hierarchy.
#### What is the Creative Library?
The Creative Library is where Lampbook's style and anti-slop settings are.
#### What is a setting/premise/adventure?
- **Setting** - A setting is the world your stories take place in - its lore, locations, and ground rules.
- **Premise** - A premise is the details of the setting, from the perspective of a person's life. Where they are in the world, who they are, what they do, and who they know.
- **Adventure** - An adventure is where the first storyteller message is defined: where exactly you are, who is with you, what they might be saying, and what is in front of you. For people familiar with SillyTavern, this is the equivalent of a greeting message.
#### What are all these options in the Library?
- **Voice** - Prose style definition (instruction + an example). You can pick one at a time (or none). It's injected into both entity generation (ladders) and the chat system prompt.
- **Directives** - Short one-line rules. You can select multiple, they will be joined together and added to the system prompt.
- **Seed groups** - Simple word pools. Two words per generation are fused into one seed phrase that can influence the result without dictating it. Recently drawn words are avoided so it doesn't loop through the same seeds.
- **Refinement steps** - Steps that are taken to change the model output. There is an optional Identify pass that quotes problems (schema-constrained list), and the Apply pass fixes ONLY those findings, word for word elsewhere. Empty findings skip the step entirely.
- **Openings** - Curated sample openings, used by the adventure generator. The adventure generator borrows their manner/writing style when writing an opening scene. Every sample is editable or removable including the defaults if you don't like them, and shipped defaults can be restored from the surface header.
- **Reference prose** - Human-written passages used as a baseline when measuring what a model overuses. These are not sent to the model as a prompt, they are used during slop analysis.
- **Slop profiles** - Each slop profile is a record of habits measured during analysis. It can capture repeated phrases, overused words, structures, punctuation and grammar tics. Slop profiles are built from the probe scenes and/or saved play transcripts. Everything listed is mechanically scannable and repaired during generation. It's recommended to use only one model per slop profile.
#### How do I access the mature options?
Under parameters there is an option to enable mature content. Enabling it will immediately give you access to your partner preference, the mature ladders, the mature beat variation, and the mature slop probe.
#### How do I use image generation?
You have to check "enable play image generation" in the image settings. The art pane will immediately appear next to the main message area, and you can click the buttons there to manually generate images. If you want to use automatic image creation, enable the settings.  You need to have a running image generation server or it won't generate any images.
#### Can I use weather detection without image generation?
Yes, you can. It uses your LLM server for detection.

## Technical FAQ
#### How does message branching/deleting/editing work?
Nothing is ever destroyed. Forking at a message (aka swiping/swipes), deleting a message, and regenerating a reply all create a new adventure file containing the kept history. The old branch stays on the disk. Branch files record their parent, the fork point, and what kind of divergence they are (`swipe`, `fork`, `edit`, `delete`). If you want to delete something permanently, you can find it in the data directory and delete it there.
#### How do I see what's being sent to the model?
You can find the entire prompt and sampler parameters by pressing the button called "view prompt" right underneath where you write your replies, to the left of the send button.
#### Where is all the data stored?
Data lives in `project/data/` as plain JSON:
`settings/<id>.json`,
`settings/<id>/premises/<id>.json`,
`settings/<id>/premises/<id>/adventures/<id>.json`,
`characters/`,
`presets/`, 
`ladders/`, 
`creative-library.json`,
`slop-profiles.json`, 
`ui-prefs.json`, 
and `config.json`.
#### How do I add a theme?
To add a theme: create `css/theme-<id>.css`, link it in `web/index.html`, and add it to `THEMES` in `js/theme.js`.
#### What are theme extras?
Each theme can register panels that mount into the play stage's `#stageExtras` slot (a column beside the transcript). Themes with no registered extras simply don't have the column.
#### How do I add a theme extra?
Create the file in `js/ui/extras/` and import it in `js/main.js`.

## License

Lampbook is licensed under the GNU Affero General Public License v3.0
(AGPLv3). See [`LICENSE`](LICENSE) for the full text.

The bundled Indie Flower font (`project/web/fonts/IndieFlower-Regular.woff2`) is
licensed under the SIL Open Font License, Version 1.1 (OFL-1.1). See
[`project/web/fonts/OFL-IndieFlower.txt`](project/web/fonts/OFL-IndieFlower.txt)
for the license text.
