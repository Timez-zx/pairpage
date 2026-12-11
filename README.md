# pairpage

Get on the same page with your coding agent.

<p align="center">
  <img src="docs/demo.svg" width="840" alt="Before: you ask the agent to make a line clearer, and it cannot tell which line, because it only sees the chat. With pairpage: a page opens beside the chat. You select a sentence on it, the agent gets the selection and suggests an edit, and you accept or reject it on the page.">
</p>

An agent built into an IDE shares your editor. Agent apps such as Codex, Claude Code and OpenCode are built around a chat, with no good editor or reader beside it where you and the agent look at the same thing. pairpage adds that page: it opens a local file in your browser, next to the chat.

- **Point, don't paste.** Select a passage or box a figure, then ask. The agent sees what you selected, with its file, line and page.
- **Review every edit.** Each change the agent makes is a suggestion: accept it or reject it.
- **Read together.** Open a PDF, ask about what you select, and let the agent mark the passages worth reading.

Today it opens LaTeX projects, with the source beside a live PDF, Markdown files, with the source beside a live preview, and PDFs to read. The goal is any local file. Everything runs on your computer.

## Install

Needs Python 3, and TeX with `latexmk` for LaTeX projects. Use it on your own computer, not over SSH.

**Claude Code**

```sh
claude plugin marketplace add Timez-zx/pairpage
claude plugin install pairpage@pairpage
```

Then run `/pairpage:open` in a new session. To get updates on their own, turn on auto-update in `/plugin` → Marketplaces → pairpage.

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

## Usage

Ask the agent in your chat:

- **A LaTeX paper:** “Use pairpage to open paper.tex”. Select a passage on the page, then ask about it or ask for a rewrite.
- **A Markdown file:** “Use pairpage to open notes.md”. The preview follows what you type; select in it and ask, as in a paper. No TeX needed.
- **A PDF:** “Use pairpage to read https://arxiv.org/abs/1706.03762” (or a file such as ~/Downloads/attention.pdf). It opens in a reader beside the chat, with no paper needed; select text and ask, or “mark the passages about training cost”.
- **A Google Doc** (Claude Desktop with the Google Docs connector): “Use pairpage to open https://docs.google.com/document/d/…”. It opens beside the chat; select text there and say what to change. Nothing to install. Edits arrive as suggestions; **Tools → Review suggested edits → Accept all** takes them all.
- **An Overleaf project:** “Use pairpage to open https://www.overleaf.com/project/…”. Select in the source or the PDF and say what to change. Edits arrive as comments with **Accept** and **Reject** buttons; works on the free plan.
- **Done:** “Close pairpage”. An editor nobody uses for 30 minutes closes on its own.

## More

Shortcuts, History, the command line, how it works and its limits are in the [guide](docs/guide.md).

## License

MIT
