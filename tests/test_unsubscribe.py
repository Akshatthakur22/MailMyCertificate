"""Unsubscribe tokens, suppression list and skip-on-send."""

import base64
import email
import io
import json
import os
import sys
import tempfile
import unittest
from email.header import decode_header, make_header
from pathlib import Path
from unittest.mock import MagicMock, patch

os.environ['FLASK_SECRET_KEY'] = 'unit-test-only-key'
os.environ['NODE_ENV'] = 'test'
os.environ['DATABASE_URL'] = ''
os.environ['ANALYTICS_DB_PATH'] = ':memory:'
os.environ['GOOGLE_CREDENTIALS_JSON'] = json.dumps({'web': {'client_id': 'test', 'client_secret': 'test', 'auth_uri': 'https://a.test', 'token_uri': 'https://t.test'}})
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))

from api import index as api  # noqa: E402

ORGANIZER = 'organizer@example.test'
PERSON = 'person@example.test'


class UnsubscribeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        env = patch.dict(os.environ, {
            'SUPPRESSION_DB_PATH': os.path.join(self.tmp.name, 's.db'),
            'UNSUBSCRIBE_SECRET': 'test-secret',
            'DATABASE_URL': '',
            'APP_URL': 'https://mailmycertificate.tech',
        })
        env.start()
        self.addCleanup(env.stop)
        self.org = api.suppression.organizer_id(ORGANIZER)
        self.token = api.suppression.make_token(self.org, PERSON)
        self.client = api.app.test_client()
        self.gmail = MagicMock()
        self.gmail.users().messages().send().execute.return_value = {'id': 'm1'}
        self.gmail.users().messages().send.reset_mock()

    def send(self, recipient=PERSON, organizer=ORGANIZER, **overrides):
        with self.client.session_transaction() as s:
            s['csrf_token'] = 'c'
            s['email'] = organizer
            s['credentials'] = {'token': 't', 'refresh_token': 'r', 'scopes': []}
        data = {
            'recipient': recipient, 'subject': 'Certificate', 'body': 'Hi <b>Asha</b>',
            'event_name': 'HackFest', 'organizer_name': 'Code Club',
            'attachment': (io.BytesIO(b'%PDF-1.7 test'), 'certificate.pdf'), **overrides,
        }
        with patch.object(api, 'build', return_value=self.gmail):
            return self.client.post('/api/send-email', data=data,
                                    content_type='multipart/form-data', headers={'X-CSRF-Token': 'c'})

    def sent_message(self):
        raw = self.gmail.users().messages().send.call_args.kwargs['body']['raw']
        return email.message_from_bytes(base64.urlsafe_b64decode(raw))

    # Tokens
    def test_token_round_trip_hides_the_address(self):
        self.assertEqual(api.suppression.verify_token(self.token),
                         (self.org, api.suppression.recipient_hash(self.org, ' PERSON@example.test ')))
        self.assertNotIn('person', self.token)

    def test_tampered_or_foreign_tokens_are_rejected(self):
        other = api.suppression.make_token(self.org, 'other@example.test')
        swapped = '.'.join(other.split('.')[:3] + [self.token.split('.')[3]])
        for bad in ('', None, 'x', self.token[:-1], self.token + '\n', swapped):
            self.assertIsNone(api.suppression.verify_token(bad))
        with patch.dict(os.environ, {'UNSUBSCRIBE_SECRET': 'different'}):
            self.assertIsNone(api.suppression.verify_token(self.token))

    # Endpoint
    def test_get_confirms_without_unsubscribing(self):
        response = self.client.get(f'/api/unsubscribe?token={self.token}')
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'<form method="post"', response.data)
        self.assertFalse(api.suppression.is_suppressed(self.org, PERSON))

    def test_one_click_post_is_idempotent(self):
        for _ in range(2):
            response = self.client.post(f'/unsubscribe?token={self.token}',
                                        data={'List-Unsubscribe': 'One-Click'})
            self.assertEqual(response.status_code, 200)
        self.assertTrue(api.suppression.is_suppressed(self.org, 'Person@Example.test'))

    def test_invalid_token_is_refused(self):
        self.assertEqual(self.client.post('/api/unsubscribe?token=nope').status_code, 400)

    def test_database_never_contains_the_address(self):
        self.client.post(f'/api/unsubscribe?token={self.token}')
        stored = Path(os.environ['SUPPRESSION_DB_PATH']).read_bytes()
        self.assertNotIn(PERSON.encode(), stored)
        self.assertNotIn(ORGANIZER.encode(), stored)

    # Sending
    def test_message_has_footer_headers_and_pdf(self):
        self.assertTrue(self.send(subject='Café\r\nBcc: x@example.test').get_json()['success'])
        msg = self.sent_message()
        url = f'https://mailmycertificate.tech/unsubscribe?token={self.token}'
        self.assertEqual(msg['List-Unsubscribe'].strip(), f'<{url}>')
        self.assertEqual(msg['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
        self.assertIsNone(msg['Bcc'])
        self.assertEqual(str(make_header(decode_header(msg['Subject']))), 'Café Bcc: x@example.test')
        parts = {p.get_content_type(): p.get_payload(decode=True) for p in msg.walk() if not p.is_multipart()}
        for kind in ('text/plain', 'text/html'):
            self.assertIn(b'because you participated in HackFest organized by Code Club.', parts[kind])
            self.assertIn(url.encode(), parts[kind])
        self.assertIn(b'&lt;b&gt;', parts['text/html'])
        self.assertTrue(parts['application/pdf'].startswith(b'%PDF-'))

    def test_unsubscribed_recipient_is_skipped_for_that_organizer_only(self):
        self.client.post(f'/api/unsubscribe?token={self.token}')
        result = self.send(recipient='PERSON@example.test').get_json()
        self.assertTrue(result['skipped'])
        self.gmail.users().messages().send.assert_not_called()
        self.assertTrue(self.send(recipient='other@example.test').get_json()['success'])
        self.assertTrue(self.send(organizer='someone@else.test').get_json()['success'])

    def test_send_is_refused_when_the_list_is_unavailable(self):
        with patch.dict(os.environ, {'VERCEL': '1', 'FLASK_DEBUG': ''}):
            response = self.send()
        self.assertEqual(response.status_code, 503)
        self.gmail.users().messages().send.assert_not_called()

    def test_event_and_organizer_are_required(self):
        for field in ('event_name', 'organizer_name'):
            self.assertEqual(self.send(**{field: ' '}).status_code, 400)

    def test_json_send_without_certificate_is_rejected(self):
        with self.client.session_transaction() as s:
            s['credentials'] = 'x'
        response = self.client.post('/api/send-email', json={
            'recipient': PERSON, 'subject': 's', 'body': 'b'})
        self.assertEqual(response.status_code, 400)

    # Scopes
    def test_only_the_needed_scopes_are_requested(self):
        web = {'client_id': 'x', 'client_secret': 'y', 'auth_uri': 'https://a.test', 'token_uri': 'https://t.test'}
        with patch.object(api, 'CLIENT_SECRETS', {'web': web}):
            flow = api.get_flow()
        self.assertEqual(flow.oauth2session.scope, [
            'https://www.googleapis.com/auth/gmail.send', 'openid',
            'https://www.googleapis.com/auth/userinfo.email'])


if __name__ == '__main__':
    unittest.main()
