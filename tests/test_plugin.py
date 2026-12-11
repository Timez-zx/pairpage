"""Run both native hook configurations against the packaged editor on loopback."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core'))
sys.path.insert(0, str(ROOT / 'hosts' / 'codex'))
from agents import edited_files


class PluginTest(unittest.TestCase):
    def test_patch_events(self):
        event = {'tool_name': 'apply_patch', 'tool_input': {'command':
                 '*** Update File: a.tex\n*** Move to: with spaces.tex\n*** Add File: new.tex'}}
        self.assertEqual(edited_files('codex', event), ['with spaces.tex', 'new.tex'])
        for response in ('Exit code: 1\nM untouched.tex', {'exit_code': 1, 'output': 'M untouched.tex'}):
            self.assertEqual(edited_files('codex', dict(event, tool_response=response)), [])
        self.assertEqual(edited_files('claude', event), [])

    def test_codex_session_log(self):
        # A shell-run `apply_patch` fires no hook; the editor finds the write in the chat's session log instead.
        import session_log as codex_log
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
        with tempfile.TemporaryDirectory(prefix='texvibe release ') as tmp:
            folder = Path(tmp).resolve()
            chat = folder / 'chat'
            chat.mkdir()
            with ZipFile(archive) as bundle:
                bundle.extractall(folder)
            plugin = folder / 'texvibe'
            paper = plugin / 'example'
            main = paper / 'main.tex'
            env = dict(os.environ, XDG_CACHE_HOME=str(folder / 'cache'), CODEX_THREAD_ID='same-id',
                       PLUGIN_ROOT=str(plugin), CLAUDE_PLUGIN_ROOT=str(plugin))
            def cli(*args):
                return subprocess.check_output([sys.executable, plugin / 'core/texvibe.py', *args],
                                               env=env, cwd=folder, text=True, timeout=30)
            with ThreadPoolExecutor(max_workers=2) as pool:
                codex = pool.submit(cli, 'open', '--agent', 'codex', main)
                claude = pool.submit(cli, 'open', '--agent', 'claude', '--session-id', 'same-id', main)
                info, other = json.loads(codex.result()), json.loads(claude.result())
            registry = folder / 'cache/texvibe/servers' / f"{info['port']}.json"
            pid = json.loads(registry.read_text())['pid']
            self.addCleanup(os.kill, pid, signal.SIGTERM)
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


if __name__ == '__main__':
    unittest.main()
