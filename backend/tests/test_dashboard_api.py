import csv
import io
from pathlib import Path
import queue
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import webserver as server
from sqlite_store import save_detection


def png(color='green'):
    output = io.BytesIO()
    Image.new('RGB', (4, 4), color).save(output, format='PNG')
    return output.getvalue()


class DashboardAPI(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        server.app.config.update(TESTING=True, DATABASE=self.root / 'events.db', DATA_DIR=self.root, MAX_CONTENT_LENGTH=8 * 1024 * 1024)
        server.latest_telemetry = None
        server.pi_command_queue.clear()
        self.client = server.app.test_client()
        self.now = datetime.now(timezone.utc)

    def tearDown(self):
        server.pi_command_queue.clear()
        self.directory.cleanup()

    def upload(self, name='Bear-001.png', timestamp=None, confidence='0.96', content=None):
        return self.client.post('/upload', data={'image': (io.BytesIO(content if content is not None else png()), name),
            'animal': 'Bear', 'timestamp': timestamp or self.now.isoformat(), 'filename': name, 'confidence': confidence})

    def seed(self, animal, confidence, hours=0, identity=None):
        key = identity or f'{animal}-{hours}'
        save_detection(key, animal, (self.now - timedelta(hours=hours)).isoformat(), confidence,
            f'static/{key}.png', self.root / 'events.db')

    def test_fresh_start_and_empty_history(self):
        response = self.client.get('/api/detections').get_json()
        self.assertEqual(response['events'], [])
        self.assertEqual(response['total'], 0)
        self.assertEqual(self.client.get('/api/detection').status_code, 404)
        self.assertEqual(self.client.get('/api/detections/summary').get_json()['total'], 0)

    def test_upload_creates_static_and_round_trips(self):
        response = self.upload()
        self.assertEqual(response.status_code, 201)
        event = response.get_json()['event']
        self.assertEqual(event['animal'], 'Bear')
        self.assertEqual(event['deterrent'], 'Unconfirmed')
        with self.client.get(event['image_url']) as image_response:
            self.assertEqual(image_response.data, png())
        self.assertEqual(self.client.get('/api/detections').get_json()['total'], 1)
        self.assertEqual(self.client.get('/api/detection').get_json()['threat'], 'Bear')

    def test_duplicate_and_filename_protection(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload(content=png('red')).status_code, 200)
        self.assertEqual(self.upload(timestamp=(self.now + timedelta(seconds=1)).isoformat(), content=png('red')).status_code, 409)
        self.assertEqual((self.root / 'static' / 'Bear-001.png').read_bytes(), png())
        self.assertEqual(self.client.get('/api/detections').get_json()['total'], 1)
        self.assertEqual(len((self.root / 'detection.txt').read_text().splitlines()), 1)

    def test_rejected_upload_does_not_create_image_or_event(self):
        for value in ('abc', 'NaN', 'Infinity', '-.1', '1.1'):
            self.assertEqual(self.upload(confidence=value).status_code, 400)
        self.assertEqual(self.upload(content=b'not a PNG').status_code, 400)
        self.assertEqual(self.upload(name='page.html').status_code, 400)
        self.assertEqual(self.upload(timestamp='invalid').status_code, 400)
        self.assertFalse((self.root / 'static' / 'Bear-001.png').exists())

    def test_image_cleanup_after_database_failure(self):
        with self.assertLogs(server.app.logger, level='ERROR'), patch.object(server, 'save_detection', side_effect=sqlite3.OperationalError('simulated')):
            self.assertEqual(self.upload().status_code, 500)
        self.assertFalse((self.root / 'static' / 'Bear-001.png').exists())
        self.assertEqual(self.upload().status_code, 201)

    def test_search_filters_and_pagination(self):
        self.seed('Bear', .95, 1)
        self.seed('Bear', .65, 2)
        self.seed('Dog', .99, 3)
        self.seed('Bear', .99, 48)
        result = self.client.get('/api/detections?animal=Bear&confidence=.9&since=' + (self.now - timedelta(hours=24)).isoformat().replace('+', '%2B')).get_json()
        self.assertEqual(result['total'], 1)
        self.assertEqual(result['events'][0]['confidence'], .95)
        self.assertEqual(self.client.get('/api/detections?q=dog').get_json()['total'], 1)
        self.assertEqual(self.client.get('/api/detections?q=%25').get_json()['total'], 0)
        self.assertEqual(self.client.get('/api/detections?q=%27%20OR%201=1--').get_json()['total'], 0)
        page = self.client.get('/api/detections?limit=2&offset=2').get_json()
        self.assertEqual(len(page['events']), 2)
        self.assertEqual(page['total'], 4)

    def test_invalid_filters_return_actionable_error(self):
        for query in ('confidence=NaN', 'confidence=2', 'limit=0', 'offset=-1', 'since=garbage', 'since=2026-11-28&until=2026-11-27'):
            self.assertEqual(self.client.get('/api/detections?' + query).status_code, 400)

    def test_summary_uses_event_time_not_upload_order(self):
        self.seed('Bear', .9, 2)
        self.seed('Dog', .8, 3)
        self.seed('Bear', .7, 48)
        result = self.client.get('/api/detections/summary').get_json()
        self.assertEqual(result['total'], 3)
        self.assertEqual(result['last24h'], 2)
        self.assertEqual(result['bearLast24h'], 1)
        self.assertAlmostEqual(result['averageConfidence'], .85)
        self.assertEqual(sum(hour['count'] for hour in result['activity']), 2)

    def test_filtered_export_includes_every_page_and_safe_cells(self):
        for index in range(30):
            self.seed('Bear', .95, index / 10, identity=str(index))
        self.seed('Dog', .9)
        self.seed('=DANGEROUS()', .7)
        response = self.client.get('/api/detections/export.csv?animal=Bear')
        rows = list(csv.DictReader(io.StringIO(response.data.decode())))
        self.assertEqual(len(rows), 30)
        self.assertEqual({row['animal'] for row in rows}, {'Bear'})
        all_rows = list(csv.DictReader(io.StringIO(self.client.get('/api/detections/export.csv').data.decode())))
        self.assertTrue(any(row['animal'].startswith("'=DANGEROUS") for row in all_rows))

    def test_telemetry_is_cached_and_rejects_bad_types(self):
        self.assertIsNone(self.client.get('/api/status').get_json()['telemetry'])
        self.assertEqual(self.client.post('/api/telemetry', json={'cpu_temp': 48.2, 'cpu_usage': 20}).status_code, 200)
        data = self.client.get('/api/status').get_json()['telemetry']
        self.assertIn('received_at', data)
        self.assertEqual(data['cpu_temp'], 48.2)
        self.assertEqual(self.client.post('/api/telemetry', json={'cpu_temp': 'hot'}).status_code, 400)
        self.assertEqual(self.client.post('/api/telemetry', json=[]).status_code, 400)

    def test_socket_initial_detection_and_command_queue_ack(self):
        self.seed('Bear', .9)
        socket = server.socketio.test_client(server.app)
        initial = socket.get_received()
        self.assertTrue(any(item['name'] == 'detection_update' for item in initial))
        socket.emit('manual_trigger', {'device': 'horn', 'action': 'test', 'request_id': 'test-1'})
        result = socket.get_received()[-1]['args'][0]
        self.assertFalse(result['ok'])
        commands = queue.Queue()
        server.pi_command_queue['mock-pi'] = commands
        socket.emit('manual_trigger', {'device': 'horn', 'action': 'test', 'request_id': 'test-2'})
        result = socket.get_received()[-1]['args'][0]
        self.assertTrue(result['ok'])
        self.assertEqual(result['queued_count'], 1)
        self.assertEqual(result['request_id'], 'test-2')
        self.assertIn('unconfirmed', result['message'])
        self.assertEqual(commands.get_nowait()['device'], 'horn')
        socket.disconnect()

    def test_history_persists_across_clients(self):
        self.upload()
        other_browser = server.app.test_client()
        self.assertEqual(other_browser.get('/api/detections').get_json()['total'], 1)

    def test_sse_cleanup_does_not_remove_replacement_connection(self):
        first = self.client.get('/api/manual_commands/stream?pi_id=mock', buffered=False)
        second = self.client.get('/api/manual_commands/stream?pi_id=mock', buffered=False)
        replacement = server.pi_command_queue['mock']
        first.close()
        self.assertIs(server.pi_command_queue['mock'], replacement)
        second.close()
        self.assertNotIn('mock', server.pi_command_queue)

    def test_review_persists_without_changing_prediction(self):
        event = self.upload().get_json()['event']
        response = self.client.patch(f"/api/detections/{event['id']}/review", json={
            'verdict': 'not_bear', 'note': 'A dog near the tree; low light.'})
        self.assertEqual(response.status_code, 200)
        updated = response.get_json()['event']
        self.assertEqual(updated['animal'], 'Bear')
        self.assertEqual(updated['confidence'], .96)
        self.assertEqual(updated['review_status'], 'not_bear')
        self.assertIn('low light', updated['review_note'])
        self.assertIsNotNone(updated['reviewed_at'])
        another_client = server.app.test_client()
        self.assertEqual(another_client.get('/api/detections?review=not_bear').get_json()['total'], 1)
        self.assertEqual(another_client.get('/api/detections?review=pending').get_json()['total'], 0)
        stats = another_client.get('/api/detections/summary').get_json()
        self.assertEqual(stats['reviewed'], 1)
        self.assertEqual(stats['pendingReview'], 0)
        self.assertEqual(stats['confirmedBears'], 0)
        self.assertEqual(stats['bearLast24h'], 1)
        csv_text = another_client.get('/api/detections/export.csv?review=not_bear').data.decode()
        self.assertIn('not_bear', csv_text)
        self.assertIn('A dog near the tree', csv_text)
        self.assertEqual(another_client.get('/api/detections?q=low%20light').get_json()['total'], 1)

    def test_review_validation_and_reset(self):
        event_id = self.upload().get_json()['event']['id']
        url = f'/api/detections/{event_id}/review'
        for data in ({'verdict':'wrong'}, {'verdict':'confirmed_bear', 'note':['bad']},
                     {'verdict':'confirmed_bear', 'note':'x' * 2001}):
            self.assertEqual(self.client.patch(url, json=data).status_code, 400)
        self.assertEqual(self.client.get('/api/detections?review=wrong').status_code, 400)
        self.assertEqual(self.client.patch('/api/detections/999/review', json={'verdict':'pending'}).status_code, 404)
        self.client.patch(url, json={'verdict':'confirmed_bear', 'note':'Visible bear'})
        self.assertEqual(self.client.get('/api/detections/summary').get_json()['confirmedBears'], 1)
        self.client.patch(url, json={'verdict':'pending', 'note':'Need a closer look'})
        self.assertEqual(self.client.get('/api/detections/summary').get_json()['pendingReview'], 1)

    def test_old_database_is_migrated_without_losing_events(self):
        from sqlite_store import connect
        with connect(self.root / 'events.db') as connection:
            connection.execute("""CREATE TABLE detections (id INTEGER PRIMARY KEY,
                event_key TEXT NOT NULL UNIQUE, animal TEXT NOT NULL, timestamp TEXT NOT NULL,
                confidence REAL NOT NULL, image_path TEXT NOT NULL)""")
            connection.execute("INSERT INTO detections VALUES (1, 'existing', 'Bear', ?, .9, 'static/old.png')", (self.now.isoformat(),))
        result = self.client.get('/api/detections').get_json()
        self.assertEqual(result['total'], 1)
        self.assertEqual(result['events'][0]['review_status'], 'pending')
        self.assertEqual(result['events'][0]['id'], 1)



if __name__ == '__main__':
    unittest.main()
