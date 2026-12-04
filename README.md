# Quick Tools: QoL

One button in the SillyTavern chat bar that opens one menu, replacing a row of separate extension buttons.

Quick Tools bundles seven small quality-of-life extensions into a single extension:

| Tool | What it does |
| --- | --- |
| **Characters** | Switch characters fast, with favorites, recents, search, and grid/list view. |
| **Lorebook** | Read-only viewer for every lorebook that applies to the current chat. |
| **Preset** | Chat Completion toggles, pinned quick toggles, profiles (toggles + sampler settings), and toggle import between presets. |
| **Summary** | Summary Bell: reminds you every N messages, sends your summary prompt, lets you review it, then saves it as long-term memory and hides the old messages. |
| **Format last message** | Wraps narration in `*asterisks*` and dialogue in `"quotes"` (formatting only, wording is never changed). |
| **Input preview** | Shows how your message will be formatted before you send it. |
| **Delete buttons** | Per-message "delete from here / after here" button, always with a confirmation. |

The menu also has quick switches for **Auto-format**, **Format AI replies**, and **Auto-close symbols** (auto-pairs `*`, `"`, `(`, `[` and so on while typing).

## Install

1. In SillyTavern, open **Extensions → Install extension** and paste this repository's URL.
2. Reload SillyTavern (fully close and reopen the app if you are on mobile).
3. A toolbox button appears in the chat bar. Tap it to open the menu.

**Remove the old standalone versions first** (Qmrk, Qchr, Qlb, Qmrkprv, Qdlt, Qprst, Qsmmry). If they stay installed next to this one, you get duplicate buttons, panels that overlap, and auto-close symbols that double up.

If an update does not seem to apply, uninstall the extension, install it again, then reload.

## Your data carries over

Quick Tools keeps the same settings keys as the original extensions, so these should survive the switch:

- Formatter settings, character favorites and recents, preset pins and profiles, Quick Delete options.
- Summary Bell settings, prompt, and the summaries saved inside each chat.

## Summary Bell location

In **Extensions → Summary Bell → Bell location** you can choose:

- **Inside Quick Tools** (default for new installs): no separate bell. The toolbox button rings and turns gold when a summary is due, and the Summary row shows a count.
- **Floating**: a draggable bell.
- **Bottom bar**: a bell next to the other bar icons.

If you used Summary Bell before, your saved choice is kept. Change it there if you want the separate bell gone.

## Notes

- **Preset** works with Chat Completion only.
- **Quick Delete** and the **formatter** keep their own settings drawers in the Extensions panel.
- Written for SillyTavern 1.19. It uses the `activate` and `enable` hooks in `manifest.json`.
- Disabling the extension needs a reload to fully take effect.

## File layout

Everything sits in the repository root, with no subfolders:

```
manifest.json   style.css   index.js
formatter.js    characters.js   lorebook.js   preview.js
delete.js       delete-core.js
preset.js       preset-data.js  preset-profiles.js
summary.js
```

`index.js` is the hub. Each tool is its own file that exports `init()`, and panel tools also export `toggle()`, `close()` and `isOpen()`.

## Adding another tool

1. Add the file next to the others, with an `init()` export.
2. In `index.js`, import it and add it to `MODULES`.
3. Add a row for it in `GROUPS` (`kind` can be `panel`, `action`, or `switch`).
4. Put its CSS in `style.css`.
