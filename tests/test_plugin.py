"""Run both native hook configurations against the packaged editor on loopback."""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core'))
import hostapi
from hostapi import load
from common import free_port, stop_editor
from paper import post as hook_post   # how the hooks reach an editor: a POST with no body


def edited_files(agent, event):
    return load(agent).edited_files(event)


@contextmanager
def workspace(prefix):
    """A temporary folder for one test: its copy of the plugin, its paper and, as XDG_CACHE_HOME=<folder>/cache, its editors.
    Leaving it stops the editors still registered there and waits for them, then removes the folder. An editor writes its
    handover file on the way out: a folder removed before that was "not empty", or came back holding only that file."""
    folder = Path(tempfile.mkdtemp(prefix=prefix)).resolve()
    try:
        yield folder
    finally:
        for entry in list((folder / 'cache/pairpage/servers').glob('*.json')):
            try:
                stop_editor(json.loads(entry.read_text()))
            except (OSError, ValueError):   # it exited by itself meanwhile
                pass
        deadline = time.monotonic() + 15    # a build outlives the editor that started it by a few seconds, and writes here
        while folder.exists():
            try:
                shutil.rmtree(folder)
            except OSError:
                if time.monotonic() > deadline:
                    raise
                time.sleep(.2)


class PluginTest(unittest.TestCase):
    def enterContext(self, manager):
        """unittest has this since Python 3.11; pairpage runs on 3.9 too. The context is left with the cleanups:
        after those registered later."""
        value = manager.__enter__()
        self.addCleanup(manager.__exit__, None, None, None)
        return value

    def test_core_names_no_agent(self):
        # core/ is agent-neutral: everything specific to an agent lives in hosts/<name>/ (see core/hostapi.py).
        words = set(hostapi.names()) | {'claude', 'codex', 'opencode', 'apply_patch'}
        for path in sorted((ROOT / 'core').rglob('*')):
            if path.suffix in ('.py', '.js', '.css', '.html'):
                text = path.read_text(encoding='utf-8').lower()
                for word in words:
                    self.assertNotIn(word, text, f'{path.relative_to(ROOT)} names {word!r}; move it to hosts/')

    def test_adapters(self):
        self.assertEqual(hostapi.names(), ['claude', 'codex', 'opencode'])
        for name in hostapi.names():
            self.assertEqual(load(name).name, name)
        self.assertEqual(load('codex').edit_tool, 'apply_patch')
        self.assertIsNone(load('opencode').edit_tool)
        self.assertIn('setup', load('claude').commands())

    def test_patch_events(self):
        event = {'tool_name': 'apply_patch', 'tool_input': {'command':
                 '*** Update File: a.tex\n*** Move to: with spaces.tex\n*** Add File: new.tex'}}
        self.assertEqual(edited_files('codex', event), ['with spaces.tex', 'new.tex'])
        for response in ('Exit code: 1\nM untouched.tex', {'exit_code': 1, 'output': 'M untouched.tex'}):
            self.assertEqual(edited_files('codex', dict(event, tool_response=response)), [])
        self.assertEqual(edited_files('claude', event), [])

    def test_codex_session_log(self):
        # A shell-run `apply_patch` fires no hook; the editor finds the write in the chat's session log instead.
        from hosts.codex import session_log as codex_log
        with tempfile.TemporaryDirectory() as home:
            day = Path(home, 'sessions', '2026', '12', '10')
            day.mkdir(parents=True)
            log = day / 'rollout-2026-12-10T00-00-00-0123abcd-ef45.jsonl'
            log.write_text('{"type": "session_meta"}\n')
            got = []
            old = os.environ.get('CODEX_HOME')
            os.environ['CODEX_HOME'] = home
            try:
                self.assertEqual(codex_log.find('0123abcd-ef45'), str(log.resolve()))
                follower = codex_log.Follower(got.append)
                self.assertFalse(follower.follow(str(Path(home, 'elsewhere.jsonl'))))
                self.assertTrue(follower.follow(str(log)))
                changes = {'/p/a.tex': {'type': 'update', 'move_path': None},
                           '/p/b.tex': {'type': 'update', 'move_path': '/p/c.tex'},
                           '/p/d.tex': {'type': 'delete'}}
                event = {'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': {
                    'type': 'FileChange', 'status': 'completed', 'changes': changes}}}
                with log.open('a') as f:
                    f.write(json.dumps(event) + '\n{"partial": ')
                deadline = time.time() + 3
                while len(got) < 2 and time.time() < deadline:
                    time.sleep(0.05)
            finally:
                if old is None:
                    os.environ.pop('CODEX_HOME', None)
                else:
                    os.environ['CODEX_HOME'] = old
            self.assertEqual(got, ['/p/a.tex', '/p/c.tex'])

    def test_packaged_workflow(self):
        archive = subprocess.check_output([sys.executable, ROOT / 'scripts/package_plugin.py'], text=True).strip()
        with workspace('pairpage release ') as folder:
            chat = folder / 'chat'
            chat.mkdir()
            with ZipFile(archive) as bundle:
                bundle.extractall(folder)
            plugin = folder / 'pairpage'
            paper = plugin / 'example'
            main = paper / 'main.tex'
            env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'), CODEX_THREAD_ID='same-id', CODEX_HOME=str(folder / 'codex'),
                       PLUGIN_ROOT=str(plugin), CLAUDE_PLUGIN_ROOT=str(plugin))
            def cli(*args):
                return subprocess.check_output([sys.executable, plugin / 'core/pairpage.py', *args],
                                               env=env, cwd=folder, text=True, timeout=30)
            with ThreadPoolExecutor(max_workers=2) as pool:
                codex = pool.submit(cli, 'open', '--agent', 'codex', main)
                claude = pool.submit(cli, 'open', '--agent', 'claude', '--session-id', 'same-id', main)
                info, other = json.loads(codex.result()), json.loads(claude.result())
            self.assertTrue(info['attached_to_chat'])
            self.assertNotEqual(info['running'], other['running'])
            self.assertEqual(other['url'], info['url'])
            self.assertEqual(json.loads(cli('open', '--agent', 'opencode', main))['url'], info['url'])
            setup = json.loads(cli('setup', '--project', paper, '--session-id', 'same-id', main))
            self.assertEqual(setup['url'], info['url'])
            self.assertTrue((paper / '.claude/launch.json').is_file())
            def api(path, body=None):
                data = json.dumps(body).encode() if body is not None else None
                with urlopen(info['url'] + path, data=data, timeout=5) as response:
                    return json.load(response)
            def hook(host, event, **fields):
                config = plugin / 'hosts' / host / 'hooks.json'
                handler = json.loads(config.read_text())['hooks'][event][0]
                if 'matcher' in handler:
                    self.assertRegex(fields['tool_name'], handler['matcher'])
                payload = dict(cwd=str(chat), hook_event_name=event, session_id='same-id', **fields)
                return subprocess.check_output(handler['hooks'][0]['command'], env=env, shell=True,
                                               input=json.dumps(payload), text=True, timeout=5)
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                state = api('/status')
                if state['ok'] and not state['running'] and main.with_suffix('.pdf').exists():
                    break
                time.sleep(.2)
            else:
                self.fail(str(state))
            api('/state', {'file': 'sections/intro.tex', 'pdfSelection': {
                'page': 1, 'text': 'from the editor', 'src': {'file': 'sections/intro.tex', 'line': 2}}})
            selection = cli('selection', '--cwd', chat, '--main', main)
            self.assertIn('from the editor', selection)
            self.assertIn(str(paper / 'sections/intro.tex') + ':2', selection)
            for host, tool in [('codex', 'apply_patch'), ('claude', 'Edit or Write')]:
                context = json.loads(hook(host, 'UserPromptSubmit'))['hookSpecificOutput']['additionalContext']
                self.assertIn('from the editor', context)
                self.assertIn(str(paper / 'sections/intro.tex') + ':2', context)
                self.assertIn(tool, context)
            for filename, host in [('sections/intro.tex', 'codex'), ('sections/method.tex', 'claude')]:
                target = paper / filename
                with target.open('a') as source:
                    source.write('\n% test suggestion\n')
                if host == 'codex':
                    hook(host, 'PostToolUse', tool_name='apply_patch', tool_response=f'Exit code: 0\nM {target}')
                else:
                    hook(host, 'PostToolUse', tool_name='Edit', tool_input={'file_path': str(target)})
                self.assertEqual(api('/src?f=' + filename)['by'], 'agent')
            # A patch Codex applies from the shell fires no hook: the editor finds it in the chat's session log.
            log = folder / 'codex/sessions/2026/12/10/rollout-2026-12-10T00-00-00-same-id.jsonl'
            log.parent.mkdir(parents=True)
            log.write_text('{"type": "session_meta"}\n')
            # with no body, as the hook posts it: the editor reads none here, and one left unread can reset the connection
            self.assertTrue(hook_post(info['port'], '/follow?host=codex&log=' + quote(str(log))))
            target = paper / 'sections/results.tex'
            with target.open('a') as source:
                source.write('\n% from a shell patch\n')
            change = {'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': {'type': 'FileChange',
                      'status': 'completed', 'changes': {str(target): {'type': 'update', 'move_path': None}}}}}
            with log.open('a') as session:
                session.write(json.dumps(change) + '\n')
            deadline = time.monotonic() + 3
            while api('/src?f=sections/results.tex')['by'] != 'agent' and time.monotonic() < deadline:
                time.sleep(.1)
            self.assertEqual(api('/src?f=sections/results.tex')['by'], 'agent')
            api('/review', {'items': [{'action':'accept','file':'sections/intro.tex','line':2}]})
            for host in ('codex', 'claude'):
                self.assertIn('accepted 1', hook(host, 'UserPromptSubmit'))
                self.assertNotIn('accepted 1', hook(host, 'UserPromptSubmit'))
            reader = json.loads(cli('read', main.with_suffix('.pdf'), '--main', main))
            doc = reader['id']
            api('/status?read=' + doc)
            api('/read/state', {'id':doc,'page':1,'selection':{'page':1,'text':'from the PDF reader'}})
            selection = cli('selection', '--cwd', chat, '--main', main)
            self.assertIn('from the PDF reader', selection)
            self.assertNotIn('from the editor', selection)
            for host in ('codex', 'claude'):
                context = json.loads(hook(host, 'UserPromptSubmit'))['hookSpecificOutput']['additionalContext']
                self.assertIn('from the PDF reader', context)
                self.assertIn('--doc ' + doc, context)
            cli('note', '--main', main, '--doc', doc, '--page', '1', '--quote', 'Example Paper', '--note', 'Reader note')
            self.assertEqual(api('/read?id=' + doc)['notes'][0]['note'], 'Reader note')
            api('/state', {'paused':True})
            api('/read/state', {'id':doc,'page':1,'paused':True})
            for host in ('codex', 'claude'):
                self.assertEqual(hook(host, 'UserPromptSubmit'), '')


    def test_update_replaces_editor(self):
        """`open` after a pairpage update replaces the old editor on its port, keeping what only it knew."""
        folder = self.enterContext(workspace('pairpage update '))
        plugin = folder / 'pairpage'
        junk = shutil.ignore_patterns('__pycache__', '*.pdf', '*.aux', '*.log', '*.fls', '*.fdb_latexmk', '*.synctex.gz', '.*')
        for part in ('core', 'hosts', 'example'):
            shutil.copytree(ROOT / part, plugin / part, ignore=junk)
        main = plugin / 'example/main.tex'
        env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'))
        servers = folder / 'cache/pairpage/servers'
        def cli(*args):
            return json.loads(subprocess.check_output([sys.executable, plugin / 'core/pairpage.py', *args],
                                                      env=env, cwd=folder, text=True, timeout=30))
        def editor(port):
            return json.loads((servers / f'{port}.json').read_text())
        first = cli('open', '--agent', 'opencode', main)
        def api(path, body=None):
            data = json.dumps(body).encode() if body is not None else None
            with urlopen(first['url'] + path, data=data, timeout=5) as response:
                return json.load(response)
        old = editor(first['port'])
        self.assertEqual(api('/main')['code'], old['code'])
        api('/status')
        self.assertTrue(hook_post(first['port'], '/mark?f=sections/intro.tex'))
        self.assertEqual(api('/src?f=sections/intro.tex')['by'], 'agent')
        api('/review', {'items': [{'action': 'accept', 'file': 'sections/intro.tex', 'line': 2}]})
        self.assertTrue(cli('open', '--agent', 'opencode', main)['running'])

        with (plugin / 'core/static/style.css').open('a') as css:
            css.write('\n/* a newer pairpage */\n')
        second = cli('open', '--agent', 'opencode', main)
        self.assertTrue(second['updated'])
        self.assertFalse(second['running'])
        self.assertEqual(second['url'], first['url'])
        new = editor(second['port'])
        self.assertNotEqual(new['pid'], old['pid'])
        self.assertNotEqual(new['code'], old['code'])
        self.assertEqual(api('/main')['code'], new['code'])
        # handed over: the agent's mark, and the decision not passed on to the chat yet
        self.assertEqual(api('/src?f=sections/intro.tex')['by'], 'agent')
        api('/status')
        self.assertEqual(len(api('/selection?consumer=chat')['reviews']), 1)
        self.assertTrue(cli('open', '--agent', 'opencode', main)['running'])

        # an editor still running from before the rename (registered under texvibe) gives way too
        for f in servers.glob('*.json'):
            os.kill(json.loads(f.read_text())['pid'], signal.SIGTERM)
        deadline = time.monotonic() + 10
        while list(servers.glob('*.json')) and time.monotonic() < deadline:
            time.sleep(.1)
        renamed = folder / 'cache/texvibe/servers'
        renamed.mkdir(parents=True)
        port = free_port(avoid=range(5190, 5300))
        old = subprocess.Popen([sys.executable, plugin / 'core/serve.py', main.parent, main.name, str(port)], env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(old.kill)
        reaped = ThreadPoolExecutor(max_workers=1).submit(old.wait)   # real editors are detached: no zombie to see
        deadline = time.monotonic() + 10
        while not (servers / f'{port}.json').exists() and time.monotonic() < deadline:
            time.sleep(.1)
        (servers / f'{port}.json').rename(renamed / f'{port}.json')
        third = cli('open', '--agent', 'opencode', main)
        self.assertTrue(third['updated'])
        self.assertEqual(third['port'], port)
        self.assertIsNotNone(reaped.result(5))


    def test_status_waits_for_changes(self):
        """/status?since=REV waits for a change; only files the build reads (and new files) start a build."""
        folder = self.enterContext(workspace('pairpage watch '))
        paper = folder / 'example'
        shutil.copytree(ROOT / 'example', paper, ignore=shutil.ignore_patterns('*.pdf', '*.aux', '*.log', '*.fls', '*.fdb_latexmk', '.*'))
        (paper / 'notes.txt').write_text('not read by the build\n')
        env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'))
        info = json.loads(subprocess.check_output([sys.executable, ROOT / 'core/pairpage.py', 'open', '--agent', 'opencode',
                                                   paper / 'main.tex'], env=env, cwd=folder, text=True, timeout=30))
        servers = folder / 'cache/pairpage/servers'
        def api(path):
            with urlopen(info['url'] + path, timeout=15) as response:
                return json.load(response)
        def built():
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                state = api('/status')
                if state['finished'] and not state['running']:
                    return state
                time.sleep(.2)
            self.fail(str(state))
        self.assertIn('sections/intro.tex', api('/status')['sources'])   # from the start, not only once the first build ends
        first = built()
        self.assertIn('sections/intro.tex', first['sources'])
        time.sleep(1)
        rev = api('/status')['rev']
        start = time.monotonic()
        self.assertEqual(api(f'/status?since={rev}')['rev'], rev)   # nothing changed: held, then the same answer
        self.assertGreater(time.monotonic() - start, 3)
        (paper / 'notes.txt').write_text('changed, still not read\n')
        time.sleep(2.5)
        self.assertEqual(api('/status')['finished'], first['finished'])
        rev = api('/status')['rev']
        def edit():
            time.sleep(.5)
            with (paper / 'sections/intro.tex').open('a') as source:
                source.write('\n% edited\n')
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(edit)
            start = time.monotonic()
            answer = api(f'/status?since={rev}')
        self.assertLess(time.monotonic() - start, 2)
        self.assertNotEqual(answer['rev'], rev)
        self.assertNotEqual(answer['sources']['sections/intro.tex'], first['sources']['sections/intro.tex'])
        deadline = time.monotonic() + 45
        while api('/status')['finished'] == first['finished'] and time.monotonic() < deadline:
            time.sleep(.2)
        self.assertNotEqual(built()['finished'], first['finished'])


    def test_stop_and_idle_exit(self):
        """`stop` ends an editor; one nobody has used for a while ends on its own, not counting time the computer slept."""
        folder = self.enterContext(workspace('pairpage stop '))
        paper = folder / 'example'
        shutil.copytree(ROOT / 'example', paper, ignore=shutil.ignore_patterns('*.pdf', '*.aux', '*.log', '*.fls', '*.fdb_latexmk', '.*'))
        servers = folder / 'cache/pairpage/servers'
        def cli(*args, **env):
            return json.loads(subprocess.check_output([sys.executable, ROOT / 'core/pairpage.py', *args], cwd=folder, text=True,
                                                      timeout=30, env=dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'), **env)))
        def gone(port, wait):
            deadline = time.monotonic() + wait
            while (servers / f'{port}.json').exists() and time.monotonic() < deadline:
                time.sleep(.2)
            return not (servers / f'{port}.json').exists()
        idle = cli('open', '--agent', 'opencode', paper / 'main.tex', PAIRPAGE_IDLE_EXIT='3')
        self.assertTrue(gone(idle['port'], 30))
        # frozen for longer than the limit, as when the computer sleeps: it was not idle then, so it stays, and exits later
        slept = cli('open', '--agent', 'opencode', paper / 'main.tex', PAIRPAGE_IDLE_EXIT='4')
        pid = json.loads((servers / f"{slept['port']}.json").read_text())['pid']
        os.kill(pid, signal.SIGSTOP)
        try:
            time.sleep(6)
        finally:
            os.kill(pid, signal.SIGCONT)
        self.assertFalse(gone(slept['port'], 2))
        self.assertTrue(gone(slept['port'], 30))
        opened = cli('open', '--agent', 'opencode', paper / 'main.tex')
        self.assertFalse(opened['running'])
        self.assertEqual(cli('stop', paper / 'main.tex')['stopped'][0]['port'], opened['port'])
        self.assertTrue(gone(opened['port'], 1))
        cli('open', '--agent', 'opencode', paper / 'main.tex')
        self.assertEqual(len(cli('stop', '--all')['stopped']), 1)
        self.assertEqual(cli('stop', '--all')['stopped'], [])


    def test_read_without_paper(self):
        """With no paper open, `read` opens the PDF in the reading library, attached to the chat; no TeX involved."""
        folder = self.enterContext(workspace('pairpage library '))
        servers = folder / 'cache/pairpage/servers'
        env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'))
        run = lambda *args, stdin=None: subprocess.check_output([sys.executable, ROOT / 'core/pairpage.py', *map(str, args)], cwd=folder,
                                                                text=True, timeout=60, env=env, input=stdin)
        pdf = folder / 'paper to read.pdf'
        pdf.write_bytes(b'%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n')
        reader = json.loads(run('read', pdf, '--agent', 'claude', '--session-id', 'library-chat'))
        doc, port = reader['id'], int(reader['url'].split(':')[2].split('/')[0])
        self.assertEqual(json.loads(next(servers.glob('*.json')).read_text())['main'], '-')
        with urlopen(f'http://127.0.0.1:{port}/') as page:   # no paper: the root is the PDF read last
            self.assertTrue(page.geturl().endswith('/read/' + doc))
        def post(path, data):
            req = Request(f'http://127.0.0.1:{port}{path}', data=json.dumps(data).encode(), headers={'Content-Type': 'application/json'})
            with urlopen(req, timeout=5) as r:
                return json.load(r)
        with urlopen(f'http://127.0.0.1:{port}/status?read={doc}', timeout=10):
            pass
        post('/read/state', {'id': doc, 'page': 2, 'selection': {'page': 2, 'text': 'read on its own'}})
        hook = lambda session: run('hook', '--agent', 'claude', stdin=json.dumps({'session_id': session, 'cwd': str(folder), 'prompt': 'x'}))
        context = json.loads(hook('library-chat'))['hookSpecificOutput']['additionalContext']
        self.assertIn('read on its own', context)
        self.assertIn('note --doc ' + doc, context)   # no --main: there is no paper
        self.assertEqual(hook('another-chat'), '')     # the library is attached to the chat that read it
        self.assertIn('read on its own', run('selection'))
        run('note', '--doc', doc, '--page', '2', '--quote', 'read on its own', '--note', 'Library note')
        with urlopen(f'http://127.0.0.1:{port}/read?id={doc}') as r:
            self.assertEqual(json.load(r)['notes'][0]['note'], 'Library note')
        self.assertEqual(json.loads(run('stop'))['stopped'][0]['port'], port)   # no paper in this folder: stop closes the library


    def test_markdown_file(self):
        """A Markdown file opens with a preview the page renders: nothing is built, and no TeX is needed. Its folder's
        Markdown files are the sources, its pictures are served, and the agent's edits are suggestions as in a paper."""
        import paper
        tools, paper.TOOLS = paper.TOOLS, ('a-tex-tool-nobody-has',)
        try:
            self.assertEqual(paper.missing_tools('paper.tex'), ['a-tex-tool-nobody-has'])
            self.assertEqual(paper.missing_tools('notes.md'), [])
        finally:
            paper.TOOLS = tools
        folder = self.enterContext(workspace('pairpage markdown '))
        notes = folder / 'notes'
        (notes / 'sub').mkdir(parents=True)
        (notes / 'node_modules/pkg').mkdir(parents=True)
        (notes / 'README.md').write_text('# Notes\n\nA paragraph.\n\n![a dot](dot.png)\n')
        (notes / 'sub/more.md').write_text('# More\n')
        (notes / 'node_modules/pkg/README.md').write_text('# someone else\'s\n')
        (notes / 'plain.txt').write_text('not Markdown\n')
        (notes / 'dot.png').write_bytes(b'\x89PNG\r\n\x1a\n')
        before = sorted(p.name for p in notes.iterdir())
        env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'))
        def cli(*args):
            return subprocess.check_output([sys.executable, ROOT / 'core/pairpage.py', *args], env=env, cwd=folder, text=True, timeout=30)
        info = json.loads(cli('open', '--agent', 'opencode', notes / 'README.md'))
        def api(path, body=None):
            data = json.dumps(body).encode() if body is not None else None
            with urlopen(info['url'] + path, data=data, timeout=15) as response:
                return json.load(response)
        self.assertEqual(api('/main')['kind'], 'md')
        self.assertEqual(sorted(api('/status')['sources']), ['README.md', 'sub/more.md'])   # not node_modules, not the .txt
        time.sleep(1.5)   # a build would have started by now
        state = api('/status')
        self.assertEqual((state['running'], state['ok'], state['finished'], state['mtime']), (False, True, 0, 0))
        self.assertEqual(sorted(p.name for p in notes.iterdir()), before)   # nothing was built beside the file
        self.assertTrue(api('/src?f=README.md')['text'].startswith('# Notes'))
        with urlopen(info['url'] + '/file?f=dot.png', timeout=5) as picture:   # the preview's pictures, and nothing else
            self.assertEqual(picture.headers['Content-Type'], 'image/png')
            self.assertEqual(picture.headers['Content-Security-Policy'], 'sandbox')
        for path in ('/src?f=plain.txt', '/file?f=plain.txt', '/file?f=README.md', '/file?f=../cache/x.png', '/file?f=missing.png'):
            with self.assertRaises(HTTPError, msg=path) as refused:
                urlopen(info['url'] + path, timeout=5)
            self.assertEqual(refused.exception.code, 404, path)
        saved = Request(info['url'] + '/src?f=README.md', data=b'# Notes\n\nSaved from the page.\n', method='POST')
        with urlopen(saved, timeout=5) as response:
            self.assertIn('mtime', json.load(response))
        self.assertEqual((notes / 'README.md').read_text(), '# Notes\n\nSaved from the page.\n')
        with (notes / 'sub/more.md').open('a') as source:
            source.write('\nAdded by the agent.\n')
        cli('mark', notes / 'sub/more.md')
        self.assertEqual(api('/src?f=sub/more.md')['by'], 'agent')
        api('/state', {'file': 'README.md', 'pdfSelection': {'text': 'picked in the preview', 'src': {'file': 'README.md', 'line': 3, 'toLine': 3}}})
        selection = cli('selection', '--cwd', folder, '--main', notes / 'README.md')
        self.assertIn('Markdown editor', selection)
        self.assertIn('Selected in the rendered preview (notes/README.md:3)', selection)
        self.assertIn('picked in the preview', selection)
        self.assertNotIn('PDF', selection)
        self.assertNotIn('.tex', selection)
        # with no paper to find in the folder, `stop` finds the Markdown file's editor
        stopped = json.loads(cli('stop', '--project', notes))['stopped']
        self.assertEqual([(e['port'], e['main']) for e in stopped], [(info['port'], 'README.md')])

    def test_google_doc_selection_ships(self):
        """The skill runs google-docs/selection.js in the doc's page; it must ship, and leave the clipboard alone."""
        skill = (ROOT / 'skills/open/SKILL.md').read_text()
        self.assertIn('../../google-docs/selection.js', skill)
        self.assertIn('insertComment', skill)   # the agent signs its suggestions with its model name
        script = (ROOT / 'google-docs/selection.js').read_text()
        self.assertIn('new W.DataTransfer()', script)   # its own clipboard object, not the user's
        self.assertNotIn('navigator.clipboard', script)
        sys.path.insert(0, str(ROOT / 'scripts'))
        import package_plugin
        self.assertIn('google-docs/selection.js', package_plugin.SOURCES)

    def test_overleaf_review_ships(self):
        """The skill runs overleaf/review.js in the project's page; it must ship and offer what the skill calls."""
        skill = (ROOT / 'skills/open/SKILL.md').read_text()
        self.assertIn('../../overleaf/review.js', skill)
        script = (ROOT / 'overleaf/review.js').read_text()
        for name in ('suggest', 'selection', 'text'):
            self.assertIn('pairpageOverleaf.' + name + '(', skill)
            self.assertRegex(script, r'window\.pairpageOverleaf = \{[^}]*\b%s\b' % name)
        self.assertIn('if (window.pairpageOverleaf) return', script)   # running it again changes nothing
        sys.path.insert(0, str(ROOT / 'scripts'))
        import package_plugin
        self.assertIn('overleaf/review.js', package_plugin.SOURCES)
        if shutil.which('node'):
            run = subprocess.run(['node', '--check', str(ROOT / 'overleaf/review.js')], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == '__main__':
    unittest.main()
