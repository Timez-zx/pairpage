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
- **History:** when the paper is in git, the sidebar's History view lists the commits that touched it, newest first, with each one's author, time and sections. The newest commit is picked when you open it; click another commit, your last pull, or "To now" on a commit for everything since. The pick opens in place: its changes, by section, each marked on the PDF with a bar in its author's color. Click one for the same before/after card, read only, and step through them with `]` and `[`. In a pull or "To now", each change names the commit it came from; point at one to light up that commit's other changes, or click its name to see only that commit. Only the picked commit's changes are marked, and leaving History clears them.
- **Jump to the source:** double-click the PDF.
- **Other mouse actions:** ⌘C copies PDF text, and Shift+drag zooms to an area.

To try it, open `example/main.tex`.

## Requirements

- python3, standard library only.
- TeX Live or MacTeX with `latexmk`, `pdflatex` and `synctex`.
  - Ubuntu: `sudo apt-get install -y latexmk texlive-latex-extra`
  - macOS: `brew install --cask mactex-no-gui`
- A browser. The page loads CodeMirror, pdf.js and a spelling dictionary from CDNs.

## How it works

- **`app/serve.py`** serves the page and rebuilds with latexmk whenever a file changes. It also answers SyncTeX lookups and registers itself in `~/.cache/texvibe/servers/`.
- **Suggestions:** a `PostToolUse` hook (`app/texvibe.py mark`) tells the editor which file versions Claude wrote with its Edit and Write tools. The page turns those changes into suggestions and loads any other change on disk as it is.
- **History:** read-only `git log`, `git show` and `git blame` in the paper folder. A range's changes are credited by `git blame`, deleted lines by `git blame --reverse`; the section names come from git's TeX hunk headers (`app/tex.gitattributes`).
- **Prompt hook:** a `UserPromptSubmit` hook (`app/texvibe.py hook`) adds to each prompt, while an editor for that project is open, the current selection, the edits the user accepted or rejected since the last prompt, the edits still waiting for review, and the last build's errors.
- **macOS:** when the paper is in a folder macOS keeps apps out of, such as ~/Documents, Claude starts the editor from its shell instead of through the app.
- **Files it writes in your project:**
  - `.claude/launch.json`: the server configuration.
  - `<paper>/.editor-state.json`: what you are looking at.

  Both are added to `.git/info/exclude`, never to a tracked file.

## Without Claude Code

Any agent that can run a command can use the core:

```bash
python3 app/texvibe.py serve [main.tex]    # run the editor in this terminal
python3 app/texvibe.py mark FILE           # after the agent edits FILE: show the change as a suggestion
python3 app/texvibe.py selection           # print what is selected, with file:line
```

Without `mark`, a change on disk loads without review. For an agent that can't run a command after each edit, start the editor with `serve --review-all`; then every change on disk becomes a suggestion.

## Security

The server listens on 127.0.0.1 and has no login. Anyone with a shell on the same machine can read and write the paper through it.

## Limits

- PDF word boxes are estimated from pdf.js text runs, so they can be off by a character.
- The card's readable text comes from a small LaTeX renderer for prose: tables, math and unusual macros show approximately.
- Text generated by a macro maps to the line that calls the macro.
- History lists commits that are in your local clone: pull to see a co-author's latest work. It skips merge commits; a range still shows what a merge changed, without an author.

## License

MIT
