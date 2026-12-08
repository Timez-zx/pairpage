---
name: open
description: Open the texvibe LaTeX editor with a live PDF preview for this project's paper, where the user selects text to ask about it and accepts or rejects each edit. Use when the user asks to open texvibe or the paper editor, or to write or revise a LaTeX paper with a live preview.
---

# Open the texvibe editor

The plugin root is two folders above this skill's base directory; below, `TEXVIBE` means `<base directory>/../../app/texvibe.py`.

## 1. Set up

Run from the project root, passing the main `.tex` file if the user named one:

```bash
python3 "TEXVIBE" setup [path/to/main.tex]
```

It prints JSON:

- Exit code 3 with `candidates`: several papers. Ask the user which one, then run it again with that file.
- `missing` is not empty: TeX is not installed (texvibe needs `latexmk`, `pdflatex` and `synctex`). Tell the user and show them `install`. Run it only after they say yes, because it usually needs sudo. Without sudo, TinyTeX installs into the home folder (https://yihui.org/tinytex/); ask before downloading it too.
- Otherwise you get the configuration `name`, its `port` and `url`. The script also writes `.claude/launch.json` and lists `.claude/launch.json` and `.editor-state.json` in `.git/info/exclude`, never in a tracked file.

## 2. Open it

- If you have a preview tool that starts servers from `.claude/launch.json` (the Claude desktop app's `preview_start`), call it with `name`. The editor opens in the Browser pane. If `running` is true, it is already up; open `url` in the pane.
  - macOS can block the app from reading the paper folder. Then the server exits and its log says `texvibe: cannot read`. Stop that server, run `command` in the background from your shell, and open `url` in the pane.
- Otherwise run `command` in the background and give the user `url`.
- texvibe supports sessions on the user's own computer only. If this session runs on a remote machine, say so and suggest opening the paper in a local session.

The first build can take a few seconds. If the page shows a build error, read `<main>.log` in the paper folder.

## 3. Tell the user how to use it

Keep it short:

- **Ask about a passage:** drag over PDF text, or drag on blank space to box a figure. Then write to you in chat; the selection comes with the message.
- **Review edits:** when you edit, a card on the PDF shows the old and new text with Accept and Reject.
- **Jump to source:** double-click the PDF to go to that line in the source.

## While the editor is open

- **Selection context:** each user message carries a `[texvibe]` note with what they have selected and its `file:line`. Act on that when they say "this", "here" or "this paragraph".
- **Edit directly:** when asked for a change, edit the `.tex` files without asking first. The editor turns each edit into a suggestion the user accepts or rejects; Reject writes the old text back. Don't paste the new text into chat for approval.
- **Small edits:** keep one sentence per line and keep edits focused, so each suggestion reads cleanly. Don't reflow untouched text.
- **Don't compile:** don't run `latexmk` yourself, because the editor rebuilds on every change. After an edit, check the build with `curl -s localhost:PORT/status` (`ok` and `errors`).
- **More context:** `.editor-state.json` in the paper folder holds the open file, cursor, visible lines, PDF page and pending edits.
