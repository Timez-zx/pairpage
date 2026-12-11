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

- If `running` is true, the editor is already up: open `url` in the Browser pane, or give the user `url`.
- If `start_from_shell` is true, the paper is in a folder macOS keeps apps out of (such as ~/Documents), so a server the app starts can't read it. Run `command` in the background from your shell and open `url` in the Browser pane.
- Otherwise, if you have a preview tool that starts servers from `.claude/launch.json` (the Claude desktop app's `preview_start`), call it with `name`. The editor opens in the Browser pane.
  - If that server exits and its log says `texvibe: cannot read`, or the tool starts a server on another port than `port` (it can read another project's `.claude/launch.json`), stop that server, run `command` in the background from your shell, and open `url` in the pane.
- Otherwise run `command` in the background and give the user `url`.
- texvibe supports sessions on the user's own computer only. If this session runs on a remote machine, say so and suggest opening the paper in a local session.

The first build can take a few seconds. If the page shows a build error, read `<main>.log` in the paper folder.

## 3. Tell the user how to use it

Keep it short:

- **Ask about a passage:** drag over PDF text, or drag on blank space to box a figure. Then write to you in chat; the selection comes with the message.
- **Review edits:** when you edit, a card on the PDF shows the old and new text with Accept and Reject.
- **History:** if the paper is in git, the sidebar's History view shows who changed what, per commit or since the last pull, with the changes typeset into the PDF (removed words struck through in red, added words underlined in green). Click a change on the PDF for its card.
- **Jump to source:** double-click the PDF to go to that line in the source.

## While the editor is open

- **Selection context:** each user message carries a `[texvibe]` note with what they have selected and its `file:line`. Act on that when they say "this", "here" or "this paragraph".
- **Review results:** the same note says which of your edits the user rejected or accepted since your last message, which still wait for review, and whether the last build failed. When they rejected an edit, its original text is back; take that into account before you change the passage again.
- **Edit directly:** when asked for a change, edit the `.tex` files with your Edit or Write tool, without asking first. The editor turns each such edit into a suggestion the user accepts or rejects; Reject writes the old text back. Don't paste the new text into chat for approval.
  - The plugin's edit hook tells the editor which changes are yours. A change made any other way, with a shell command, a script or git, loads without review, so don't edit the paper that way.
- **Small edits:** keep one sentence per line and keep edits focused, so each suggestion reads cleanly. Don't reflow untouched text.
- **Don't compile:** don't run `latexmk` yourself, because the editor rebuilds on every change. After an edit, check the build with `curl -s localhost:PORT/status` (`ok` and `errors`).
- **Reading a paper with the user:** when they want to read a downloaded PDF together, download it if needed (ask first), then run `python3 "TEXVIBE" read PAPER.pdf` from the project root and open the printed `url` in a new Browser pane tab (or give it to the user). The `[texvibe]` note then says when they are in the reader, with what they selected there and its page, and gives the command to add a note. Read the PDF's text from the `.txt` file it names. Quote 5 to 15 words exactly as printed, so the reader can find them, and write the note in your own words.
- **More context:** `.editor-state.json` in the paper folder holds the open file, cursor, visible lines, PDF page and pending edits.
