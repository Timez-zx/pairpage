# pairpage

Get on the same page with your coding agent.

pairpage opens a local file in your browser, beside your chat with Claude Code, Codex or OpenCode. The agent sees what you are looking at and what you select. You see every change it makes, and accept or reject each one.

- **Point instead of pasting.** Select a passage, or box a figure, then write in chat. The selection goes with your message, with its file, line and page.
- **Review every edit.** A change the agent makes shows up as a suggestion, with the text before and after. Accept or reject it; the agent hears your decision with your next message.
- **Read together.** Open a PDF in a reader tab. Ask about what you select, and have the agent mark the passages worth reading, each with a note.
- **Local, for any agent.** The server listens on 127.0.0.1 and your files stay on your computer. The core is a small command line that names no agent; each agent plugs in through a thin adapter.

**What it opens today:** LaTeX projects, with the source beside a live PDF, and PDFs to read and annotate. The aim is any local file you edit or read with an agent; more file types are planned.

pairpage was formerly called texvibe: see [Upgrading from texvibe](#upgrading-from-texvibe).

## Install

Needs Python 3 and, for LaTeX projects, TeX with `latexmk`. Use it on your own computer, not over SSH.

**Claude Code**

```sh
claude plugin marketplace add Timez-zx/pairpage
claude plugin install pairpage@pairpage
```

Then run `/pairpage:open` in a new session.

**Codex**

```sh
codex plugin marketplace add Timez-zx/pairpage
codex plugin add pairpage@pairpage
```

Trust the two pairpage hooks in `/hooks`, then ask “Use pairpage to open paper.tex” in a new chat. Allow the editor to run outside the sandbox.

**OpenCode**

```sh
git clone https://github.com/Timez-zx/pairpage.git ~/pairpage
mkdir -p ~/.config/opencode/skills && ln -s ~/pairpage/skills/open ~/.config/opencode/skills/
```

Then ask “Use pairpage to open paper.tex”, and open the URL it returns.

**Developing:** `claude --plugin-dir "$PWD"`, or `codex plugin marketplace add .` from the checkout.

### Upgrading from texvibe

The plugin has a new name, so remove the old one and install pairpage as above. In Claude Code:

```sh
claude plugin uninstall texvibe@texvibe
claude plugin marketplace remove texvibe
```

- `/texvibe:open` is now `/pairpage:open`, and the command line is `core/pairpage.py`.
- The first time pairpage opens a project, it moves that project's `.texvibe/` folder (the PDFs you read and their notes) to `.pairpage/`.
- Close editors started by texvibe first: pairpage does not see them.

## Use

- **Ask about a passage:** drag over PDF text, or drag on blank space to box a figure, then write in chat. The selection goes with your message, with `file:line`.
- **Review edits:** a bar in the PDF margin marks each change your assistant makes, and the source shows it word by word. A card shows the passage before and after as readable text, with the project's macros expanded, citations numbered as in the PDF, and the words that changed marked. Accept with ⌥↩, reject with ⇧⌥⌫, and move between edits with `]` and `[`. Your assistant receives what you accepted and rejected with your next message.
- **Changes from others:** a `git pull` or another editor's save loads straight into the editor, without a card, so a co-author's text never shows up as a suggested edit.
- **History:** when the paper is in git, the sidebar's History view lists the commits that touched it, newest first, with each one's author, time and sections. A commit is the unit: the picked commit opens under its row with its changes, by section. The newest commit is picked when you open History; click another to switch, or click the picked one to fold its changes. "Your last pull" opens every commit the pull brought in, and "To now" on a commit opens it and every newer one, each with its own changes. The PDF switches to those changes typeset into the paper: removed words struck through in red, added words underlined in green, so its pages can differ from the paper's. Click a change, in the list or on the PDF, for the same before/after card, read only, and step through them with `]` and `[`; double-click the PDF to open that change's source. × on the note above the PDF, or leaving History, brings the paper back, and so does a suggested edit. If the changes can't be typeset, bars in the author's color mark them on the paper instead.
- **Read a paper together:** give the assistant a downloaded PDF, or drop one on the PDF pane. It opens in a reader tab of its own, with no source and no build, just the PDF and a sidebar of notes. Select a passage there and ask about it in chat; the assistant sees the selection and the page. The assistant can mark passages worth reading with a short note: they show as orange highlights, and `]` and `[` step through them. Drag the sidebar's edge to any width, or fold the sidebar away with « (⌘B or the top-left button brings it back); Remove all clears the notes.
- **Jump to the source:** double-click the PDF.
- **Other mouse actions:** ⌘C copies PDF text, and Shift+drag zooms to an area.

To try it, open `example/main.tex`.

## Requirements

- Python 3.9 or newer, standard library only.
- TeX Live or MacTeX with `latexmk`, `pdflatex` and `synctex`.
  - Ubuntu: `sudo apt-get install -y latexmk texlive-latex-extra`
  - macOS: `brew install --cask mactex-no-gui`
- For History's typeset changes: `latexdiff`, which comes with MacTeX and full TeX Live (Ubuntu: `texlive-extra-utils`). Without it, History marks changes with bars.
- A browser. The page loads CodeMirror, pdf.js and a spelling dictionary from CDNs.

## How it works

- **`core/serve.py`** serves the page and rebuilds with latexmk whenever a file changes. It also answers SyncTeX lookups and registers itself in `~/.cache/pairpage/servers/`.
- **Layout:** `core/` is the editor and its CLI, `core/pairpage.py`, and names no agent; a test keeps it that way. Everything specific to one agent is in `hosts/<agent>/`: an `adapter.py` (the interface is in `core/hostapi.py`) and, for agents with hooks, its `hooks.json`. The plugin manifests stay where each client looks for them: `.claude-plugin/` for Claude Code; `.codex-plugin/` and `.agents/plugins/` for Codex. All three agents share `skills/open/`.
- **Suggestions:** an edit hook runs `pairpage.py mark --hook --agent AGENT`; the agent's adapter reads the files it wrote from the hook's event (Edit and Write for Claude Code, `apply_patch` for Codex). Codex fires no hook for `apply_patch` run as a shell command, so the editor also follows each Codex chat's session log (`hosts/codex/session_log.py`) and marks the files its patches wrote. The editor checks the resulting file version before presenting the edit.
- **Chat context** includes selections, build errors and review decisions. Each client binds a chat to its last explicitly opened paper, including papers outside the working directory. Unbound legacy sessions use project-directory discovery. Each chat receives its own review updates.
- **History:** read-only `git log`, `git reflog` and `git show` in the paper folder; the section names come from git's TeX hunk headers (`core/tex.gitattributes`). Each change is placed in the current text by diffing the commit's version against it; a change whose lines were rewritten later says so. The typeset changes come from `latexdiff --flatten` run on the two versions in a temporary folder, built with latexmk and kept per range, so a range opens instantly the second time.
- **Reading:** `pairpage.py read PAPER.pdf` copies a PDF in and prints its reader's URL, `/read/<id>`. The reader saves the PDF's text, page by page, for the assistant to read, and tells the server what is selected; the prompt hook passes that on, and says which tab, the paper or the reader, the user used last. `pairpage.py note` adds a note; the reader finds the quoted words in the PDF's text and highlights them.
- **macOS:** when the paper is in a folder macOS keeps apps out of, such as ~/Documents, Claude starts the editor from its shell instead of through the app.
- **Files it writes in your project:**
  - `.claude/launch.json`: the server configuration.
  - `<paper>/.editor-state.json`: what you are looking at.
  - `<paper>/.pairpage/reading/`: PDFs opened for reading, their text and reading notes.

  All are added to `.git/info/exclude`, never to a tracked file.

## Standalone CLI

Any agent that can run a command can use the core:

```bash
python3 core/pairpage.py serve [main.tex]    # run the editor in this terminal
python3 core/pairpage.py mark FILE           # after the agent edits FILE: show the change as a suggestion
python3 core/pairpage.py selection           # print what is selected, with file:line
python3 core/pairpage.py read PAPER.pdf      # open another PDF to read with the user; prints its reader's URL
python3 core/pairpage.py note --page N --quote "words" --note "why"   # highlight a passage of it, with a note
```

Without `mark`, a change on disk loads without review. For an agent that can't run a command after each edit, start the editor with `serve --review-all`; then every change on disk becomes a suggestion.

## Package and test

From a source checkout, run `python3 scripts/package_plugin.py` to build `dist/pairpage-VERSION.zip`. The archive includes both native plugin manifests, their local marketplace entries, the shared editor, the skill, and the example paper. Extract it and run the installation commands above from its `pairpage/` folder.

Run `python3 -m unittest discover -s tests -v` with local TeX and loopback access. The integration test unpacks the release in a temporary project, starts both clients' launch paths, and exercises the hook commands with representative host events.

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
