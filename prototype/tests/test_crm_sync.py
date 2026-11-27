import io
import json
import unittest
from urllib.error import HTTPError, URLError
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1] / 'reporter'))

import crm_sync as sync

URL = 'https://crm.example.invalid/api/integrations/watchlog/leads'
CONFIG = (URL, 'x' * 32)
PAYLOAD = {'tenant_id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'revision': 1,
           'company_name': 'Fixture', 'email': 'owner@example.invalid'}
REFERENCE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'


class Response(io.BytesIO):
    status = 200


class Opener:
    def __init__(self, result):
        self.result = result
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        if isinstance(self.result, Exception):
            raise self.result
        return Response(json.dumps(self.result).encode())


class CRMTests(unittest.TestCase):
    def test_disabled_by_default(self):
        self.assertIsNone(sync.configuration({}))
        self.assertEqual(sync.run(None, None), {'disabled': True, 'attempted': 0})

    def test_config_requires_https_exact_path_secret(self):
        base = {'WATCHLOG_CRM_SYNC_ENABLED': 'true', 'WATCHLOG_CRM_INTAKE_URL': URL,
                'WATCHLOG_CRM_INTAKE_SECRET': CONFIG[1]}
        self.assertEqual(sync.configuration(base), CONFIG)
        for url in (URL.replace('https:', 'http:'), URL + '?secret=x', URL + '/other',
                    URL.replace('crm.', 'user@crm.')):
            with self.assertRaises(ValueError):
                sync.configuration({**base, 'WATCHLOG_CRM_INTAKE_URL': url})
        with self.assertRaises(ValueError):
            sync.configuration({**base, 'WATCHLOG_CRM_INTAKE_SECRET': 'short'})

    def test_receipt_matches_exact_revision(self):
        for outcome in ('created', 'updated', 'unchanged'):
            opener = Opener({'ok': True, 'outcome': outcome, 'reference': REFERENCE, 'revision': 1})
            self.assertEqual(sync.deliver(PAYLOAD, CONFIG, opener), ('synced', REFERENCE))
            self.assertEqual(json.loads(opener.requests[0].data), PAYLOAD)
            self.assertEqual(opener.requests[0].get_header('Authorization'), 'Bearer ' + CONFIG[1])
        for change in ({'revision': 2}, {'revision': True}, {'reference': 'invalid'}, {'outcome': 'stale'}, {'ok': False}):
            receipt = {'ok': True, 'outcome': 'created', 'reference': REFERENCE, 'revision': 1, **change}
            self.assertEqual(sync.deliver(PAYLOAD, CONFIG, Opener(receipt)), ('blocked', None))

    def test_transient_permanent_and_redirect_failures(self):
        for code in (408, 429, 500, 503):
            self.assertEqual(sync.deliver(PAYLOAD, CONFIG, Opener(HTTPError(URL, code, '', {}, None))), ('retry', None))
        for code in (301, 307, 401, 403, 409, 422):
            self.assertEqual(sync.deliver(PAYLOAD, CONFIG, Opener(HTTPError(URL, code, '', {}, None))), ('blocked', None))
        self.assertEqual(sync.deliver(PAYLOAD, CONFIG, Opener(URLError('offline'))), ('retry', None))
        self.assertIsNone(sync.NoRedirect().redirect_request(None, None, 307, '', {}, 'https://other.invalid'))

    def test_body_bound(self):
        opener = Opener({})
        self.assertEqual(sync.deliver({'revision': 1, 'text': 'x'*8192}, CONFIG, opener), ('blocked', None))
        self.assertEqual(opener.requests, [])

    def test_claim_committed_before_http_and_stale_mark(self):
        row = {'tenant_id': PAYLOAD['tenant_id'], 'revision': 1, 'lease_id': REFERENCE, 'payload': PAYLOAD}
        class DB:
            def __init__(self): self.events = []; self.results = [row, False, None]
            def cursor(self): return self
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def execute(self, query, args=()): self.events.append(('query', query, args)); return self
            def fetchone(self): return (self.results.pop(0),)
            def commit(self): self.events.append(('commit',))
        db = DB()
        def send(payload, config):
            self.assertEqual(db.events[-1], ('commit',))
            self.assertEqual(payload, PAYLOAD)
            return 'synced', REFERENCE
        result = sync.run(db, CONFIG, send=send)
        self.assertEqual(result['superseded'], 1)
        self.assertEqual(result['synced'], 0)
        self.assertEqual(db.events[2][2], (PAYLOAD['tenant_id'], 1, REFERENCE, 'synced', REFERENCE))


if __name__ == '__main__':
    unittest.main(verbosity=2)
