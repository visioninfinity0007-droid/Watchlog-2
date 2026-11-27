"""WatchLog product CRM sync worker. Disabled by default; no customer data in logs."""
from __future__ import annotations

import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def configuration(env):
    if env.get('WATCHLOG_CRM_SYNC_ENABLED') != 'true':
        return None
    url = env.get('WATCHLOG_CRM_INTAKE_URL', '')
    secret = env.get('WATCHLOG_CRM_INTAKE_SECRET', '')
    u = urlsplit(url)
    if (u.scheme != 'https' or not u.hostname or u.username or u.password or u.query or u.fragment
            or u.path != '/api/integrations/watchlog/leads' or len(secret.encode('utf-8')) < 32
            or not secret.isascii() or any(c.isspace() for c in secret)):
        raise ValueError('Invalid CRM sync configuration')
    return url, secret


def deliver(payload, config, opener=None):
    """Return (outcome, reference). A network failure is not a successful sync."""
    url, secret = config
    data = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(data) > 8192:
        return 'blocked', None
    request = Request(url, data=data, method='POST', headers={
        'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret,
    })
    try:
        with (opener or build_opener(NoRedirect())).open(request, timeout=15) as response:
            if response.status not in (200, 201):
                return 'retry', None
            raw = response.read(4097)
            if len(raw) > 4096:
                return 'retry', None
            receipt = json.loads(raw)
            if (not isinstance(receipt, dict) or receipt.get('ok') is not True
                    or receipt.get('outcome') not in ('created', 'updated', 'unchanged')
                    or type(receipt.get('revision')) is not int or receipt['revision'] != payload['revision']):
                return 'blocked', None
            return 'synced', str(UUID(receipt['reference']))
    except HTTPError as exc:
        return ('blocked' if 300 <= exc.code < 500 and exc.code not in (408, 429) else 'retry'), None
    except (URLError, TimeoutError, OSError):
        return 'retry', None
    except (ValueError, TypeError, KeyError):
        return 'blocked', None


def run(conn, config, send=deliver, limit=10):
    if config is None:
        return {'disabled': True, 'attempted': 0}
    stats = {'attempted': 0, 'synced': 0, 'retry': 0, 'blocked': 0, 'superseded': 0}
    # Claim one at a time; network calls occur after the claim transaction commits.
    for _ in range(limit):
        with conn.cursor() as cur:
            row = cur.execute('select wl_crm_claim_one()').fetchone()[0]
        conn.commit()
        if not row:
            break
        stats['attempted'] += 1
        outcome, reference = send(row['payload'], config)
        with conn.cursor() as cur:
            recorded = cur.execute('select wl_crm_finish(%s,%s,%s,%s,%s)', (
                row['tenant_id'], row['revision'], row['lease_id'], outcome, reference)).fetchone()[0]
        conn.commit()
        stats[outcome if recorded else 'superseded'] += 1
    return stats


def main():
    try:
        config = configuration(os.environ)
        if config is None:
            print('WatchLog CRM sync disabled')
            return 0
        from daily_report import connect
        with connect() as conn:
            stats = run(conn, config)
        print(json.dumps(stats))
        return 1 if stats['blocked'] or stats['retry'] else 0
    except Exception:
        # Never print an exception body (it could contain an HTTP payload or credential).
        print('WatchLog CRM sync unavailable')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
