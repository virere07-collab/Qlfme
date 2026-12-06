# Quick Tools: QoL

One button in the SillyTavern chat bar that opens one menu, replacing a row of separate extension buttons.

Quick Tools bundles twelve small quality-of-life extensions into a single extension:

| Tool | What it does |
| --- | --- |
| **Characters** | Switch characters fast, with favorites, recents, search, and grid/list view. |
| **Personas** | Switch personas fast, with favorites (stars), recents, search, and grid/list view. |
| **Lorebook** | Read-only viewer for every lorebook that applies to the current chat. |
| **Preset** | Chat Completion toggles, pinned quick toggles, profiles (toggles + sampler settings), and toggle import between presets. |
| **Summary** | Summary Bell: reminds you every N messages, sends your summary prompt, lets you review it, then saves it as long-term memory and hides the old messages. |
| **Chat navigator** | Two tabs. *Messages*: the current chat as a paged list with search, a who filter, "go to #" and tap-to-jump. *Chats*: every chat of a character, with your own tags, a tag filter, a note of which greeting each chat started with, open, rename, import and delete. |
| **Format last message** | Wraps narration in `*asterisks*` and dialogue in `"quotes"` (formatting only, wording is never changed). |
| **Impersonate & enhance** | *Impersonate*: the AI writes your next message as your persona. *Enhance*: the AI rewrites the draft you typed. The result is shown first and only goes into the message box when you press "Use this". Nothing is ever sent for you. |
| **Input preview** | Shows how your message will be formatted before you send it. |
| **Context details** | A draggable bubble that shows how full the context is (green, yellow, red). Tap it to see where the tokens go: preset, persona, character sheet, each lorebook, chat history and so on. |
| **Jump to first / latest message** | Two quick actions. Jumping to the first message loads older messages until message #0 is on screen. |
| **Delete buttons** | Per-message "delete from here / after here" button, always with a confirmation. |

The menu also has quick switches for **Auto-format**, **Format AI replies**, and **Auto-close symbols** (auto-pairs `*`, `"`, `(`, `[` and so on while typing).

## Install

1. In SillyTavern, open **Extensions → Install extension** and paste this repository's URL.
2. Reload SillyTavern (fully close and reopen the app if you are on mobile).
3. A toolbox button appears in the chat bar. Tap it to open the menu.

**Remove the old standalone versions first** (Qmrk, Qchr, Qlb, Qmrkprv, Qdlt, Qprst, Qsmmry, and the standalone Quick Persona, Impersonate & Enhance, Chat Navigator and Context Indicator). If they stay installed next to this one, you get duplicate buttons, panels that overlap, and auto-close symbols that double up.

If an update does not seem to apply, uninstall the extension, install it again, then reload.

## Your data carries over

Quick Tools keeps the same settings keys as the original extensions, so these should survive the switch:

- Formatter settings, character favorites and recents, preset pins and profiles, Quick Delete options.
- Persona favorites and recents, Context details size and colour limits, Chat navigator tags and greeting notes.
- Summary Bell settings, prompt, and the summaries saved inside each chat.

## Chat navigator: chat files

Tags and greeting notes are kept in SillyTavern's own extension settings, keyed by character and chat file name. Chat files are only touched by these three actions:

- **Rename** (pencil button): your tags and greeting note move to the new name. A name that already exists is refused. If you rename a chat in SillyTavern's own screen instead, its tags are not carried over, because tags are tied to the file name.
- **Import chat**: pick one or more `.jsonl` or `.json` chat files. They are added to the selected character. The imported chat is not opened, so the chat you are in is never disturbed.
- **Delete**: always asks first.

The chat that is currently open cannot be renamed or deleted from here. Open another chat first. **Chat files** and **New chat** open SillyTavern's own screens, which is also where export lives.

Group chats are not supported.

## Summary Bell location

In **Extensions → Summary Bell → Bell location** you can choose:

- **Inside Quick Tools** (default for new installs): no separate bell. The toolbox button rings and turns gold when a summary is due, and the Summary row shows a count.
- **Floating**: a draggable bell.
- **Bottom bar**: a bell next to the other bar icons.

If you used Summary Bell before, your saved choice is kept. Change it there if you want the separate bell gone.

## Notes

- **Preset** and **Context details** work with Chat Completion only.
- **Quick Delete** and the **formatter** keep their own settings drawers in the Extensions panel.
- Written for SillyTavern 1.19. It uses the `activate` and `enable` hooks in `manifest.json`.
- Disabling the extension needs a reload to fully take effect.

## File layout

Everything sits in the repository root, with no subfolders:

```
manifest.json   style.css   index.js
formatter.js    characters.js   persona.js    lorebook.js   preview.js
delete.js       delete-core.js
preset.js       preset-data.js  preset-profiles.js
summary.js      navigator.js    writer.js     context.js    jump.js
```

`index.js` is the hub. Each tool is its own file that exports `init()`, and panel tools also export `toggle()`, `close()` and `isOpen()`. Action-only tools (like `jump.js`) export the functions the hub calls.

## Adding another tool

1. Add the file next to the others, with an `init()` export.
2. In `index.js`, import it and add it to `MODULES`.
3. Add a row for it in `GROUPS` (`kind` can be `panel`, `action`, or `switch`).
4. Put its CSS in `style.css`.
