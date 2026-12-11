# pairpage

Get on the same page with your coding agent.

<p align="center">
  <img src="docs/demo.svg" width="840" alt="Before: you ask the agent to make a line clearer, and it cannot tell which line, because it only sees the chat. With pairpage: a page opens beside the chat. You select a sentence on it, the agent gets the selection and suggests an edit, and you accept or reject it on the page.">
</p>

An agent built into an IDE shares your editor. Agent apps such as Codex, Claude Code and OpenCode are built around a chat, with no good editor or reader beside it where you and the agent look at the same thing. pairpage adds that page: it opens a local file in your browser, next to the chat.

- **Point, don't paste.** Select a passage or box a figure, then ask. The agent sees what you selected, with its file, line and page.
- **Review every edit.** Each change the agent makes is a suggestion: accept it or reject it.
- **Read together.** Open a PDF, ask about what you select, and let the agent mark the passages worth reading.

Today it opens LaTeX projects, with the source beside a live PDF, and PDFs to read. The goal is any local file. Everything runs on your computer.

## Install

Needs Python 3, and TeX with `latexmk` for LaTeX projects. Use it on your own computer, not over SSH.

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

To try it, open `example/main.tex`.

## More

Shortcuts, History, the command line, how it works and its limits are in the [guide](docs/guide.md).

## License

MIT
