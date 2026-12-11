# texvibe

Write a LaTeX paper with Claude Code. The source and a live PDF sit side by side. Select text on the PDF and ask Claude about it in chat. Every edit Claude makes shows up as a suggestion, with the old and new text, that you accept or reject.

## Install

In Claude Code, at the prompt:

```
/plugin install texvibe --marketplace Timez-zx/texvibe
```

From a shell:

```bash
claude plugin install texvibe --marketplace Timez-zx/texvibe
```

In the Claude desktop app: click + next to the prompt box, then Plugins, Add marketplace `Timez-zx/texvibe`, then add texvibe.

Use texvibe in a session on your own computer. Remote (SSH) sessions are not supported, because Claude cannot open the editor in the Browser pane there.

## Use

In your paper's project, type `/texvibe:open`, or ask Claude to open the paper editor. Claude finds the main `.tex`, checks TeX, and opens the editor. In the desktop app it opens in the Browser pane; elsewhere you get a localhost URL.

- **Ask about a passage:** drag over PDF text, or drag on blank space to box a figure, then write in chat. The selection goes with your message, with `file:line`.
- **Review edits:** a bar in the PDF margin marks each change Claude makes, and the source shows it word by word. A card shows the passage before and after as readable text, with the project's macros expanded, citations numbered as in the PDF, and the words that changed marked. Accept with ⌥↩, reject with ⇧⌥⌫, and move between edits with `]` and `[`. Claude hears what you accepted and rejected with your next message.
- **Changes from others:** a `git pull` or another editor's save loads straight into the editor, without a card, so a co-author's text never shows up as Claude's edit.
- **History:** when the paper is in git, the sidebar's History view lists the commits that touched it, newest first, with each one's author, time and sections. A commit is the unit: the picked commit opens under its row with its changes, by section. The newest commit is picked when you open History; click another to switch, or click the picked one to fold its changes. "Your last pull" opens every commit the pull brought in, and "To now" on a commit opens it and every newer one, each with its own changes. The PDF switches to those changes typeset into the paper: removed words struck through in red, added words underlined in green, so its pages can differ from the paper's. Click a change, in the list or on the PDF, for the same before/after card, read only, and step through them with `]` and `[`; double-click the PDF to open that change's source. × on the note above the PDF, or leaving History, brings the paper back, and so does an edit from Claude. If the changes can't be typeset, bars in the author's color mark them on the paper instead.
- **Read a paper together:** give Claude a downloaded PDF, or drop one on the PDF pane. It opens in a reader tab of its own, with no source and no build, just the PDF and a sidebar of notes. Select a passage there and ask about it in chat; Claude sees the selection and the page. Claude can mark passages worth reading with a short note: they show as orange highlights, and `]` and `[` step through them. Drag the sidebar's edge to any width, or fold the sidebar away with « (⌘B or the top-left button brings it back); Remove all clears the notes.
- **Jump to the source:** double-click the PDF.
- **Other mouse actions:** ⌘C copies PDF text, and Shift+drag zooms to an area.

To try it, open `example/main.tex`.

## Requirements

- python3, standard library only.
- TeX Live or MacTeX with `latexmk`, `pdflatex` and `synctex`.
  - Ubuntu: `sudo apt-get install -y latexmk texlive-latex-extra`
  - macOS: `brew install --cask mactex-no-gui`
- For History's typeset changes: `latexdiff`, which comes with MacTeX and full TeX Live (Ubuntu: `texlive-extra-utils`). Without it, History marks changes with bars.
- A browser. The page loads CodeMirror, pdf.js and a spelling dictionary from CDNs.

## How it works

- **`app/serve.py`** serves the page and rebuilds with latexmk whenever a file changes. It also answers SyncTeX lookups and registers itself in `~/.cache/texvibe/servers/`.
- **Suggestions:** a `PostToolUse` hook (`app/texvibe.py mark`) tells the editor which file versions Claude wrote with its Edit and Write tools. The page turns those changes into suggestions and loads any other change on disk as it is.
- **History:** read-only `git log`, `git reflog` and `git show` in the paper folder; the section names come from git's TeX hunk headers (`app/tex.gitattributes`). Each change is placed in the current text by diffing the commit's version against it; a change whose lines were rewritten later says so. The typeset changes come from `latexdiff --flatten` run on the two versions in a temporary folder, built with latexmk and kept per range, so a range opens instantly the second time.
- **Prompt hook:** a `UserPromptSubmit` hook (`app/texvibe.py hook`) adds to each prompt, while an editor for that project is open, the current selection, the edits the user accepted or rejected since the last prompt, the edits still waiting for review, and the last build's errors.
- **Reading:** `texvibe.py read PAPER.pdf` copies a PDF in and prints its reader's URL, `/read/<id>`. The reader saves the PDF's text, page by page, for Claude to read, and tells the server what is selected; the prompt hook passes that on, and says which tab, the paper or the reader, the user used last. `texvibe.py note` adds a note; the reader finds the quoted words in the PDF's text and highlights them.
- **macOS:** when the paper is in a folder macOS keeps apps out of, such as ~/Documents, Claude starts the editor from its shell instead of through the app.
- **Files it writes in your project:**
  - `.claude/launch.json`: the server configuration.
  - `<paper>/.editor-state.json`: what you are looking at.
  - `<paper>/.texvibe/reading/`: PDFs opened for reading, their text and Claude's notes.

  All are added to `.git/info/exclude`, never to a tracked file.

## Without Claude Code

Any agent that can run a command can use the core:

```bash
python3 app/texvibe.py serve [main.tex]    # run the editor in this terminal
python3 app/texvibe.py mark FILE           # after the agent edits FILE: show the change as a suggestion
python3 app/texvibe.py selection           # print what is selected, with file:line
python3 app/texvibe.py read PAPER.pdf      # open another PDF to read with the user; prints its reader's URL
python3 app/texvibe.py note --page N --quote "words" --note "why"   # highlight a passage of it, with a note
```

Without `mark`, a change on disk loads without review. For an agent that can't run a command after each edit, start the editor with `serve --review-all`; then every change on disk becomes a suggestion.

## Security

The server listens on 127.0.0.1 and has no login. Anyone with a shell on the same machine can read and write the paper through it.

## Limits

- PDF word boxes are estimated from pdf.js text runs, so they can be off by a character.
- The card's readable text comes from a small LaTeX renderer for prose: tables, math and unusual macros show approximately.
- Text generated by a macro maps to the line that calls the macro.
- History lists commits that are in your local clone: pull to see a co-author's latest work. It skips merge commits.
- The first time a range is typeset takes a full build, a few seconds for a typical paper. latexdiff can fail on unusual markup; History then falls back to bars on the paper.

## License

MIT
