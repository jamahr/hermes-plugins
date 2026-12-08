"""Exercise the mounted FastAPI routes on temporary spaces; never launch Hermes."""
from contextlib import closing
import importlib.util
import json
import multiprocessing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from uuid import uuid4
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


SOURCE = Path(__file__).resolve().parents[1] / 'dashboard' / 'plugin_api.py'
PREFIX = '/api/plugins/hermes-spaces'
APPROVE = '  Verify 2 < 3 — without changes.  '


def backend():
    # Separate imports model the two listener processes (no shared Python state).
    name = 'spaces_api_' + uuid4().hex
    spec = importlib.util.spec_from_file_location(name, SOURCE)
    assert spec is not None and spec.loader is not None
    api = importlib.util.module_from_spec(spec)
    sys.modules[name] = api
    spec.loader.exec_module(api)
    app = FastAPI()
    app.include_router(api.router, prefix=PREFIX)
    return api, TestClient(app, raise_server_exceptions=False)


def _crash_fixture(ack):
    api, client = backend()

    class BlockedAgent:
        returncode = None

        @property
        def stdout(self):
            threading.Event().wait()  # killed with the fixture server, never a real agent

        def kill(self):
            pass

    with patch.object(subprocess, 'Popen', return_value=BlockedAgent()):
        url = PREFIX + '/spaces/test-space'
        response = client.post(url + '/act', json={'index': 0, 'key': api.fnv1a(APPROVE.strip())})
        ack.send(response.json()['job']['id'])
        threading.Event().wait()


class Routes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / '.hermes'
        self.root = Path(tmp.name) / 'spaces'
        self.base = self.root / 'test-space'
        self.base.mkdir(parents=True)
        self.url = PREFIX + '/spaces/test-space'
        env = patch.dict('os.environ', {'HOME': tmp.name, 'HERMES_SPACES_ROOT': str(self.root),
                                        'HERMES_HOME': str(self.home), 'HERMES_DATA_DIR_SUFFIX': ''})
        env.start()
        self.addCleanup(env.stop)
        self.api, self.client = backend()
        (self.base / 'space.json').write_text('{"bot":"test-bot"}')
        (self.base / 'brief.json').write_text(json.dumps({'items': [{'title': 'Verify', 'approve': APPROVE}]}))
        self.key = self.api.fnv1a(APPROVE.strip())

    def audit(self):
        return [json.loads(line) for line in (self.base / 'jobs' / 'act.log').read_text().splitlines()]

    def post_act(self, client=None, **changes):
        return (client or self.client).post(self.url + '/act', json={'index': 0, 'key': self.key, **changes})

    def test_valid_act_creates_durable_job_and_one_audit_line(self):
        self.run_job_until_cleanup()
        response = self.post_act()
        self.assertEqual(response.status_code, 200, response.text)
        job = response.json()['job']
        stored = json.loads((self.base / 'jobs' / (job['id'] + '.json')).read_text())
        self.assertEqual((stored['id'], stored['approve']), (job['id'], APPROVE.strip()))
        self.assertIn(stored['state'], ('queued', 'running'))
        row, = self.audit()
        self.assertEqual((row['space'], row['index'], row['key_prefix'], row['outcome']), ('test-space', 0, self.key[:6], 'queued'))
        self.assertTrue(row['ts'])
        self.assertNotIn(APPROVE.strip(), json.dumps(row))

    def test_changed_plan_and_invalid_body_are_logged_without_a_job(self):
        with patch.object(self.api, '_run_job') as run:
            self.assertEqual(self.post_act(key='00000000').status_code, 409)
            self.assertEqual(self.post_act(key='invalid').status_code, 422)
            self.assertEqual(self.client.post(self.url + '/act', content='{').status_code, 422)
        run.assert_not_called()
        self.assertEqual([r['outcome'] for r in self.audit()], ['plan_changed', 'invalid_body', 'invalid_body'])
        self.assertIsNone(self.audit()[1]['key_prefix'])
        self.assertEqual(list((self.base / 'jobs').glob('*.json')), [])

    def run_job_until_cleanup(self):
        """Hold the real worker in running state with only the agent process faked."""
        release = threading.Event()
        worker_exited = threading.Event()

        class FakeProcess:
            returncode = 0

            @property
            def stdout(self):
                def events():
                    release.wait(5)
                    yield '{"type":"result", "text":"DONE: checked fixture"}'
                return events()

            def wait(self):
                return 0

            def kill(self):
                release.set()

        real = self.api._run_job

        def run(*args):
            try:
                real(*args)
            finally:
                worker_exited.set()

        p = patch.object(self.api, '_run_job', side_effect=run)
        p.start()
        self.addCleanup(p.stop)
        p = patch.object(subprocess, 'Popen', return_value=FakeProcess())
        p.start()
        self.addCleanup(p.stop)
        self.addCleanup(lambda: worker_exited.wait(5))
        self.addCleanup(release.set)

    def test_second_listener_does_not_interrupt_or_duplicate_a_live_job(self):
        self.run_job_until_cleanup()
        _, other = backend()
        response = self.post_act()
        self.assertEqual(response.status_code, 200, response.text)
        seen = other.get(self.url + '/jobs').json()
        self.assertIn(seen['jobs'][0]['state'], ('queued', 'running'))
        self.assertEqual(seen['running'], [self.key])
        self.assertEqual(self.post_act(other).status_code, 409)
        self.assertEqual([r['outcome'] for r in self.audit()], ['queued', 'already_running'])

    def test_restart_persists_all_orphans_even_outside_list_limit(self):
        jdir = self.base / 'jobs'
        jdir.mkdir()
        paths = []
        for n, state in enumerate(('queued', 'running', 'done')):
            job = {'id': f'179638000000{n}-abcdef', 'key': self.key, 'state': state}
            paths.append(jdir / (job['id'] + '.json'))
            paths[-1].write_text(json.dumps(job))
        _, restarted = backend()
        response = restarted.get(self.url + '/jobs?limit=1')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([r['state'] for r in response.json()['jobs']], ['done'])
        for path in paths[:2]:
            job = json.loads(path.read_text())
            self.assertEqual(job['state'], 'interrupted')
            self.assertIn('may have made changes', job['error'])
            self.assertGreater(job['finished_at'], 0)
        first = paths[0].read_bytes()
        restarted.get(self.url + '/jobs')
        self.assertEqual(paths[0].read_bytes(), first)

    def test_worker_process_death_releases_lease_and_recovery_persists(self):
        ctx = multiprocessing.get_context('spawn')
        incoming, outgoing = ctx.Pipe(duplex=False)
        worker = ctx.Process(target=_crash_fixture, args=(outgoing,))
        worker.start()
        outgoing.close()
        try:
            self.assertTrue(incoming.poll(5), 'the mounted /act did not acknowledge a job')
            job_id = incoming.recv()
            path = self.base / 'jobs' / (job_id + '.json')
            _, observer = backend()
            job, = observer.get(self.url + '/jobs').json()['jobs']
            self.assertIn(job['state'], ('queued', 'running'))
            worker.kill()
            worker.join(5)
            self.assertFalse(worker.is_alive())
            _, restarted = backend()
            recovered, = restarted.get(self.url + '/jobs').json()['jobs']
            self.assertEqual(recovered['state'], 'interrupted')
            self.assertEqual(json.loads(path.read_text()), recovered)
            self.assertEqual([r['outcome'] for r in self.audit()], ['queued'])
        finally:
            if worker.is_alive():
                worker.kill()
                worker.join(5)
            worker.close()
            incoming.close()

    def test_audit_file_link_is_refused_without_a_job_or_target_write(self):
        jdir = self.base / 'jobs'
        jdir.mkdir()
        target = self.root / 'test-audit-target'
        target.write_text('leave unchanged')
        (jdir / 'act.log').symlink_to(target)
        with patch.object(self.api, '_run_job') as run, self.assertLogs(self.api.log, 'WARNING'):
            self.assertEqual(self.post_act().status_code, 503)
        run.assert_not_called()
        self.assertEqual(target.read_text(), 'leave unchanged')
        self.assertEqual(list(jdir.glob('*.json')), [])

    def test_worker_launch_failure_is_a_failed_record_not_a_stuck_queue(self):
        start = threading.Thread.start

        def start_or_fail(thread):
            if getattr(thread, '_target', None) is self.api._run_job:
                raise RuntimeError('test worker unavailable')
            return start(thread)

        with patch.object(threading.Thread, 'start', start_or_fail):
            response = self.post_act()
        self.assertEqual(response.status_code, 503)
        seen = self.client.get(self.url + '/jobs').json()
        self.assertEqual(seen['jobs'][0]['state'], 'failed')
        self.assertEqual(seen['running'], [])
        self.assertEqual([r['outcome'] for r in self.audit()], ['worker_unavailable'])

    def ask_with_session(self, model, count, new_thread=False, thread_bot='test-bot', missing_db=False):
        profile = self.home / 'profiles' / 'test-bot'
        profile.mkdir(parents=True)
        (profile / 'config.yaml').write_text('model:\n  default: test-current\n')
        if not missing_db:
            with closing(sqlite3.connect(profile / 'state.db')) as db, db:
                db.execute('CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT, message_count INTEGER)')
                db.execute('INSERT INTO sessions VALUES (?, ?, ?)', ('session-1', model, count))
        adir = self.base / 'asks'
        adir.mkdir()
        thread = {'bot': thread_bot, 'session_id': 'session-1'}
        (adir / 'thread.json').write_text(json.dumps(thread))
        done = threading.Event()
        observed = []

        class Process:
            stdout = ['{"type":"result", "text":"fixture answer", "session_id":"new-session"}']
            returncode = 0
            def wait(self):
                return 0
            def kill(self):
                pass

        def start(cmd, **kwargs):
            observed.append(cmd)
            return Process()

        real = self.api._run_ask

        def run(*args):
            try:
                real(*args)
            finally:
                done.set()

        with patch.object(self.api, '_run_ask', side_effect=run), patch.object(subprocess, 'Popen', side_effect=start):
            response = self.client.post(self.url + '/ask', json={'question': 'Status?', 'new_thread': new_thread})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue(done.wait(3))
        self.assertEqual(self.client.get(self.url + '/asks').json()['asks'][0]['state'], 'done')
        cmd, = observed
        archives = [json.loads(f.read_text()) for f in adir.glob('thread-*.json')]
        if '--resume' not in cmd:
            self.assertEqual(archives, [thread])
        else:
            self.assertEqual(archives, [])
            self.assertEqual(cmd[cmd.index('--resume') + 1], 'session-1')
        return cmd

    def test_model_mismatch_rotates_thread_before_resuming(self):
        self.assertNotIn('--resume', self.ask_with_session('test-old', 20))

    def test_over_150_messages_rotates_thread(self):
        self.assertNotIn('--resume', self.ask_with_session('test-current', 151))

    def test_matching_model_and_150_messages_resumes_thread(self):
        self.assertIn('--resume', self.ask_with_session('test-current', 150))

    def test_unverifiable_thread_rotates_without_creating_database(self):
        self.assertNotIn('--resume', self.ask_with_session(None, 0, missing_db=True))
        self.assertFalse((self.home / 'profiles' / 'test-bot' / 'state.db').exists())

    def test_explicit_new_thread_still_rotates(self):
        self.assertNotIn('--resume', self.ask_with_session('test-current', 10, new_thread=True))

    def test_different_bot_never_resumes_even_if_session_id_exists(self):
        self.assertNotIn('--resume', self.ask_with_session('test-current', 10, thread_bot='old-bot'))


class PromptAndDigest(unittest.TestCase):
    """The space-question prompt must make the bot cite code-found causes, act before replying, and end with
    Done/Next (a bot that guessed a cause, invented a fix and asked the user to do what it could do itself)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name) / 'example-space'
        (self.base / 'data').mkdir(parents=True)
        self.api, _ = backend()

    def latest(self, obj):
        (self.base / 'data' / 'latest.json').write_text(json.dumps(obj))

    def prompt(self):
        return self.api._prompt(self.base, {'title': 'Example Space', 'bot': 'example-bot'}, 'Why is History stale?', '')

    def test_prompt_has_no_answer_from_digest_shortcut(self):
        p = self.prompt()
        self.assertNotIn('when it is enough', p)
        self.assertNotIn('Answer from the digest', p)
        self.assertNotIn('**Do:**', p)

    def test_prompt_requires_citing_or_saying_unverified(self):
        p = self.prompt()
        self.assertIn('Never name a cause, setting or fix you have not read', p)
        self.assertIn('unverified', p)
        self.assertIn('Causes found by the collector', p)

    def test_prompt_is_proactive_and_ends_with_done_next(self):
        p = self.prompt()
        self.assertIn('Be proactive', p)
        self.assertIn("Never answer 'ask me to check X'", p)
        self.assertIn('**Done/Next:**', p)
        self.assertIn('exact sentence to paste into the main Hermes chat', p)
        self.assertIn('more access than you', p)

    def test_prompt_keeps_the_narrow_panel_shape(self):
        p = self.prompt()
        for s in ('narrow panel', 'bold', 'at most 3 short bullets', 'Under 90 words', 'Plain language'):
            self.assertIn(s, p)

    def test_ask_context_leads_the_digest(self):
        causes = ['History: failed (last attempt Sun Dec 6 02:30 ET). Reason: the portal sign-in expired. '
                  'Evidence: data/refresh_logs/history.log.',
                  'Usage feed: unknown. No scheduled pull exists.']
        self.latest({'status': 'warn', 'as_of': '2026-12-08', 'sources_status': [], 'ask_context': causes})
        (self.base / 'brief.json').write_text(json.dumps({'headline': 'Some headline', 'updated_at': 'x'}))
        d = self.api._digest(self.base)
        lines = d.splitlines()
        self.assertEqual(lines[0], 'Causes found by the collector (cite these):')
        self.assertEqual(lines[1], '- ' + causes[0])
        self.assertEqual(lines[2], '- ' + causes[1])
        self.assertLess(d.index('Causes found'), d.index('Your last brief'))
        self.assertIn('Causes found by the collector', self.api._prompt(self.base, {'title': 'T'}, 'q', ''))

    def test_no_ask_context_leaves_the_digest_unchanged(self):
        self.latest({'collected_at': '2026-12-08T00:00:00Z', 'status': 'ok',
                     'checks': [{'label': 'Search', 'status': 'ok', 'value': '1', 'detail': 'fine'}]})
        d = self.api._digest(self.base)
        self.assertNotIn('Causes found', d)
        self.assertEqual(d, 'Snapshot 2026-12-08T00:00:00Z, status ok:\n- Search: ok | 1 | fine')

    def test_empty_or_wrong_typed_ask_context_is_ignored(self):
        for bad in ([], 'text', {'a': 1}, None):
            self.latest({'status': 'ok', 'ask_context': bad})
            self.assertNotIn('Causes found', self.api._digest(self.base))


class DataCaps(unittest.TestCase):
    """latest.json has 8 MiB of headroom; an over-cap file is named in the response, never a blank page."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'spaces'
        self.base = self.root / 'big-space'
        (self.base / 'data').mkdir(parents=True)
        env = patch.dict('os.environ', {'HOME': tmp.name, 'HERMES_SPACES_ROOT': str(self.root),
                                        'HERMES_HOME': str(Path(tmp.name) / '.hermes'), 'HERMES_DATA_DIR_SUFFIX': ''})
        env.start()
        self.addCleanup(env.stop)
        self.api, self.client = backend()
        (self.base / 'space.json').write_text('{"bot":"b"}')
        (self.base / 'artifact.html').write_text('<p>x</p>')

    def put(self, name, size):
        (self.base / name).write_text(json.dumps({'status': 'ok', 'pad': 'x' * size}))

    def get(self):
        return self.client.get(PREFIX + '/spaces/big-space')

    def test_latest_between_2_and_8_mib_is_served(self):
        self.put('data/latest.json', 3 * 1024 * 1024)
        r = self.get()
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()['data']['latest']['pad']), 3 * 1024 * 1024)
        self.assertIsNone(r.json()['data_error'])

    def test_latest_over_8_mib_reports_how_big_instead_of_null_or_413(self):
        self.put('data/latest.json', 9 * 1024 * 1024)
        r = self.get()
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertIsNone(body['data']['latest'])
        self.assertRegex(body['data_error'], r'^data too large: 9\.\d MB \(latest\.json, limit 8 MB\)$')
        self.assertEqual(body['space']['data_error'], body['data_error'])
        self.assertEqual(body['artifact'], '<p>x</p>')

    def test_over_cap_space_stays_in_the_list_with_its_error(self):
        self.put('data/latest.json', 9 * 1024 * 1024)
        rows = self.client.get(PREFIX + '/spaces').json()['spaces']
        self.assertEqual([r['id'] for r in rows], ['big-space'])
        self.assertIn('data too large', rows[0]['data_error'])

    def test_other_json_keeps_the_2_mib_cap(self):
        self.put('brief.json', 3 * 1024 * 1024)
        body = self.get().json()
        self.assertIsNone(body['data']['brief'])
        self.assertRegex(body['data_error'], r'^data too large: 3\.\d MB \(brief\.json, limit 2 MB\)$')
        self.assertEqual(self.api.MAX_JSON_BYTES, 2 * 1024 * 1024)
        self.assertEqual(self.api.MAX_LATEST_BYTES, 8 * 1024 * 1024)

    def test_normal_space_has_no_error(self):
        self.put('data/latest.json', 1000)
        self.assertIsNone(self.get().json()['data_error'])


if __name__ == '__main__':
    unittest.main()
