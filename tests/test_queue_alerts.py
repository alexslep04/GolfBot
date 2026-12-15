"""Notifications that someone has joined a queue: Ranked's (the "queue" kind), and the casual
queues' (Quick Play, Rule Draft and Puzzle Rush: the "casual" kind), each told to those who
asked for them, and each at most every QUEUE_ALERT_GAP seconds."""
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import Store, create_app


class QueueAlertTests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.app = create_app(self.store)
        self.sent = []

    def run_with_pushes(self, body):
        with patch('pywebpush.webpush', side_effect=lambda subscription_info, data=None, **kwargs: self.sent.append((subscription_info['endpoint'], data))), \
                patch.object(self.store, 'push_keys', {'private': '', 'public': ''}), patch('py_vapid.Vapid.from_pem', return_value=None), \
                patch.object(self.store, 'push_file', None), TestClient(self.app) as host:
            body(host)
            time.sleep(0.2)  # (pushes go out on a worker thread)

    def test_joining_a_casual_queue_tells_those_who_asked_for_casual_queues(self):
        def body(host):
            listeners = {}
            for name, kinds in (('casual', {'casual': True}), ('ranked-only', {'queue': True}), ('both', {'queue': True, 'casual': True})):
                client = TestClient(self.app)
                self.addCleanup(client.close)
                client.get('/api/session')
                client.post('/api/push/subscribe', json={'subscription': {'endpoint': f'https://push.example/{name}', 'keys': {}}, **kinds}).raise_for_status()
                listeners[name] = client
            self.assertEqual({sub['endpoint'][-4:]: sub['casual'] for sub in self.store.push_subscriptions.values()},
                             {'sual': True, 'only': False, 'both': True})
            joiner = TestClient(self.app)
            self.addCleanup(joiner.close)
            joiner.get('/api/session')
            joiner.post('/api/queue/join', json={'username': 'Ada', 'mode': 'quick'}).raise_for_status()
            time.sleep(0.2)
            told = sorted(endpoint for endpoint, _ in self.sent)
            self.assertEqual(told, ['https://push.example/both', 'https://push.example/casual'])
            self.assertTrue(all('Ada joined the Quick Play queue' in str(data) for _, data in self.sent))
            # (Ranked is told to its own listeners, as ever)
            self.sent.clear()
            joiner.post('/api/queue/leave').raise_for_status()
            joiner.post('/api/queue/join', json={'username': 'Ada', 'mode': 'ranked'}).raise_for_status()
            time.sleep(0.2)
            self.assertEqual(sorted(endpoint for endpoint, _ in self.sent), ['https://push.example/both', 'https://push.example/ranked-only'])
            # (each queue at most every so often: Quick Play again, so soon, tells nobody)
            self.sent.clear()
            joiner.post('/api/queue/leave').raise_for_status()
            joiner.post('/api/queue/join', json={'username': 'Ada', 'mode': 'quick'}).raise_for_status()
            time.sleep(0.2)
            self.assertEqual(self.sent, [])
            # (someone in a queue themselves is not told)
            self.store.queue_alerted.clear()
            listeners['casual'].post('/api/queue/join', json={'username': 'Cy', 'mode': 'ranked'}).raise_for_status()
            self.sent.clear()
            joiner.post('/api/queue/leave').raise_for_status()
            joiner.post('/api/queue/join', json={'username': 'Ada', 'mode': 'quick'}).raise_for_status()
            time.sleep(0.2)
            self.assertEqual([endpoint for endpoint, _ in self.sent], ['https://push.example/both'])
        self.run_with_pushes(body)

    def test_waiting_for_a_puzzle_rush_tells_them_too(self):
        def body(host):
            listener = TestClient(self.app)
            self.addCleanup(listener.close)
            listener.get('/api/session')
            listener.post('/api/push/subscribe', json={'subscription': {'endpoint': 'https://push.example/l', 'keys': {}}, 'casual': True}).raise_for_status()
            racer = TestClient(self.app)
            self.addCleanup(racer.close)
            racer.get('/api/session')
            with patch.dict('os.environ', {'GOLFBOT_DEBUG': '1'}):  # (a debug server: Puzzle Rush is out whatever the date)
                racer.post('/api/race/join', json={'username': 'Bo'}).raise_for_status()
            time.sleep(0.2)
            self.assertEqual([endpoint for endpoint, _ in self.sent], ['https://push.example/l'])
        self.run_with_pushes(body)


if __name__ == "__main__":
    unittest.main()
