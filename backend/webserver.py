"""Local Flask API for Bear-Be-Gone. Camera/GPIO code is never imported here."""
import csv
import hashlib
import io
import json
import logging
import math
import os
from pathlib import Path
import queue as queue_module
import threading
import uuid
from datetime import datetime, timedelta, timezone

from filelock import FileLock
from flask import Flask, Response, jsonify, request, send_from_directory, stream_with_context
from flask_cors import CORS
from flask_socketio import SocketIO, emit
from PIL import Image, UnidentifiedImageError
from werkzeug.exceptions import BadRequest, HTTPException, RequestEntityTooLarge
from werkzeug.utils import secure_filename
from sqlite_store import connect, detection_exists, initialize_database, list_detections, save_detection, save_review, summary, where_clause

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get('BEARBEGONE_DATA_DIR', BASE_DIR)).resolve()
app = Flask(__name__, static_folder=None)
app.config.update(DATABASE=DATA_DIR / 'detections.db', DATA_DIR=DATA_DIR, MAX_CONTENT_LENGTH=8 * 1024 * 1024)
origins = os.environ.get('DASHBOARD_ORIGINS', 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173').split(',')
CORS(app, origins=origins)
socketio = SocketIO(app, cors_allowed_origins=origins, async_mode='threading')
pi_command_queue = {}
pi_command_queue_lock = threading.RLock()
telemetry_lock = threading.RLock()
latest_telemetry = None


def now_iso():
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def parse_timestamp(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        # Original Pi timestamps have no offset. Interpret those in server local time.
        return parsed.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
    except (ValueError, TypeError, OverflowError):
        raise BadRequest('Use a valid ISO date and time.') from None


def data_paths():
    root = Path(app.config['DATA_DIR'])
    (root / 'static').mkdir(parents=True, exist_ok=True)
    return root, root / 'static'


def serialize(row):
    return {'id': row['id'], 'animal': row['animal'], 'timestamp': parse_timestamp(row['timestamp']),
        'confidence': row['confidence'], 'image_url': '/static/' + Path(row['image_path'].replace('\\', '/')).name,
        'deterrent': 'Unconfirmed', 'review_status': row.get('review_status', 'pending'),
        'review_note': row.get('review_note', ''), 'reviewed_at': row.get('reviewed_at')}


def filters_from_request():
    filters = {'q': request.args.get('q', '').strip()[:200], 'animal': request.args.get('animal', '').strip()[:60]}
    if request.args.get('review'):
        if request.args['review'] not in ('pending', 'confirmed_bear', 'not_bear'):
            raise BadRequest('Choose a valid review status.')
        filters['review'] = request.args['review']
    try:
        if request.args.get('confidence'):
            value = float(request.args['confidence'])
            if not math.isfinite(value) or not 0 <= value <= 1:
                raise ValueError()
            filters['confidence'] = value
        for key in ('since', 'until'):
            if request.args.get(key):
                filters[key] = parse_timestamp(request.args[key])
        if filters.get('since') and filters.get('until') and filters['since'] >= filters['until']:
            raise ValueError()
    except ValueError:
        raise BadRequest('Check the confidence and date filters.') from None
    return filters


@app.errorhandler(HTTPException)
def http_error(error):
    message = 'Image must be smaller than 8 MB.' if isinstance(error, RequestEntityTooLarge) else error.description
    return jsonify(error=message), error.code


@app.errorhandler(Exception)
def unexpected_error(error):
    app.logger.exception('Request failed')
    return jsonify(error='The server could not complete this request. Please try again.'), 500


@app.get('/api/detections')
def detections():
    filters = filters_from_request()
    try:
        limit, offset = int(request.args.get('limit', 25)), int(request.args.get('offset', 0))
        if not 1 <= limit <= 100 or not 0 <= offset <= 1000000:
            raise ValueError()
    except ValueError:
        raise BadRequest('Invalid page size or offset.') from None
    rows, total, animals = list_detections(filters, limit, offset, app.config['DATABASE'])
    return jsonify(events=[serialize(row) for row in rows], total=total, animals=animals, limit=limit, offset=offset)


@app.patch('/api/detections/<int:event_id>/review')
def review_detection(event_id):
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.get('verdict') not in ('pending', 'confirmed_bear', 'not_bear'):
        raise BadRequest('Choose bear present, no bear, or needs review.')
    note = data.get('note', '')
    if not isinstance(note, str) or len(note) > 2000:
        raise BadRequest('Review notes must be text with at most 2,000 characters.')
    row = save_review(event_id, data['verdict'], note.strip(), now_iso(), app.config['DATABASE'])
    if row is None:
        return jsonify(error='This event no longer exists.'), 404
    event = serialize(row)
    socketio.emit('detection_reviewed', event)
    return jsonify(event=event)


@app.get('/api/detections/summary')
def detection_summary():
    since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
    return jsonify(**summary(since, app.config['DATABASE']), serverTime=now_iso())


@app.get('/api/detections/export.csv')
def export_detections():
    where, values = where_clause(filters_from_request())
    initialize_database(app.config['DATABASE'])
    database = app.config['DATABASE']

    def safe_cell(value):
        text = '' if value is None else str(value)
        return "'" + text if text.lstrip().startswith(('=', '+', '-', '@', '\t', '\r')) else text

    @stream_with_context
    def generate():
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(['id', 'animal', 'timestamp', 'confidence', 'image_path', 'review_status', 'review_note', 'reviewed_at'])
        yield buffer.getvalue()
        with connect(database) as connection:
            cursor = connection.execute('SELECT id, animal, timestamp, confidence, image_path, review_status, review_note, reviewed_at FROM detections' +
                where + ' ORDER BY julianday(timestamp) DESC, id DESC', values)
            for row in cursor:
                buffer.seek(0)
                buffer.truncate(0)
                writer.writerow([safe_cell(value) for value in row])
                yield buffer.getvalue()

    return Response(generate(), mimetype='text/csv', headers={'Content-Disposition': 'attachment; filename="bear-be-gone-events.csv"'})


@app.get('/api/status')
def status():
    with telemetry_lock:
        telemetry = dict(latest_telemetry) if latest_telemetry else None
    with pi_command_queue_lock:
        devices = list(pi_command_queue)
    return jsonify(serverTime=now_iso(), telemetry=telemetry, commandDevices=devices)


@socketio.on('connect')
def handle_connect():
    rows, _, _ = list_detections({}, 1, 0, app.config['DATABASE'])
    if rows:
        emit('detection_update', serialize(rows[0]))
    with telemetry_lock:
        if latest_telemetry:
            emit('telemetry_update', latest_telemetry)


@app.post('/api/telemetry')
def telemetry():
    global latest_telemetry
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise BadRequest('Telemetry must be a JSON object.')
    for field in ('cpu_usage', 'cpu_temp', 'memory_total', 'memory_used', 'memory_percent', 'disk_usage'):
        if field in data and (isinstance(data[field], bool) or not isinstance(data[field], (int, float)) or not math.isfinite(data[field])):
            raise BadRequest(f'{field} must be a finite number.')
    payload = {**data, 'received_at': now_iso()}
    with telemetry_lock:
        latest_telemetry = payload
    socketio.emit('telemetry_update', payload)
    return jsonify(message='Telemetry received', data=payload), 200


@app.get('/api/manual_commands/stream')
def stream_manual_commands():
    pi_id = request.args.get('pi_id', 'default_pi')[:100]
    commands = queue_module.Queue(maxsize=100)
    with pi_command_queue_lock:
        pi_command_queue[pi_id] = commands

    def generate():
        try:
            yield ': connected\n\n'
            while True:
                try:
                    command = commands.get(timeout=20)
                    yield f'data: {json.dumps(command)}\n\n'
                except queue_module.Empty:
                    yield ': keep-alive\n\n'
        finally:
            with pi_command_queue_lock:
                if pi_command_queue.get(pi_id) is commands:
                    del pi_command_queue[pi_id]

    return Response(generate(), mimetype='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


@socketio.on('manual_trigger')
def handle_manual_trigger(data):
    data = data if isinstance(data, dict) else {}
    device, action = data.get('device'), data.get('action')
    result = {'ok': False, 'device': device, 'action': action, 'request_id': data.get('request_id')}
    if device not in ('horn', 'light') or action not in ('toggle', 'test'):
        result['message'] = 'Invalid command.'
    else:
        command = {'device': device, 'action': action, 'timestamp': now_iso(), 'command_id': str(uuid.uuid4())}
        queued = 0
        with pi_command_queue_lock:
            for commands in list(pi_command_queue.values()):
                try:
                    commands.put_nowait(command)
                    queued += 1
                except queue_module.Full:
                    pass
        result.update(ok=queued > 0, queued_count=queued, command_id=command['command_id'],
            message=f'Queued for {queued} device(s). Hardware activation is unconfirmed.' if queued else 'No device is available to receive this command.')
    emit('manual_trigger_result', result)


@app.post('/upload')
def upload_image():
    file = request.files.get('image')
    animal = request.form.get('animal', '').strip()
    raw_timestamp = request.form.get('timestamp', '')
    filename = secure_filename(request.form.get('filename', ''))
    if not file or not animal or len(animal) > 60 or any(ord(c) < 32 for c in animal) or not filename:
        raise BadRequest('Include an image, animal, timestamp, filename, and confidence.')
    timestamp = parse_timestamp(raw_timestamp)
    try:
        confidence = float(request.form.get('confidence', ''))
        if not math.isfinite(confidence) or not 0 <= confidence <= 1:
            raise ValueError()
    except ValueError:
        raise BadRequest('Confidence must be a number between 0 and 1.') from None
    if Path(filename).suffix.lower() not in ('.png', '.jpg', '.jpeg'):
        raise BadRequest('Only PNG and JPEG images are accepted.')
    try:
        with Image.open(file.stream) as image:
            if image.format not in ('PNG', 'JPEG'):
                raise ValueError()
            image.verify()
        file.stream.seek(0)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise BadRequest('The uploaded file is not a valid PNG or JPEG image.') from None
    root, static = data_paths()
    event_key = hashlib.sha256(f'{animal}|{raw_timestamp}|{filename}'.encode()).hexdigest()
    if detection_exists(event_key, app.config['DATABASE']):
        return jsonify(message='Duplicate detection ignored'), 200
    destination = static / filename
    try:
        with destination.open('xb') as output:
            file.save(output)
    except FileExistsError:
        if detection_exists(event_key, app.config['DATABASE']):
            return jsonify(message='Duplicate detection ignored'), 200
        return jsonify(error='Image filename already exists'), 409
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    try:
        saved = save_detection(event_key, animal, timestamp, confidence, f'static/{filename}', app.config['DATABASE'])
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    if not saved:
        return jsonify(message='Duplicate detection ignored'), 200
    # SQLite is canonical. A legacy-log failure must not hide a stored detection.
    try:
        with FileLock(str(root / 'legacy.lock')):
            with (root / 'detection.txt').open('a') as log:
                log.write(f'{animal} Detected: {timestamp} (Confidence: {confidence})\n')
            rows = []
            if (root / 'images.csv').exists():
                with (root / 'images.csv').open(newline='') as source:
                    rows = list(csv.DictReader(source))
            rows.append({'filename': f'static/{filename}', 'confidence': confidence})
            temporary = root / 'images.csv.tmp'
            with temporary.open('w', newline='') as output:
                writer = csv.DictWriter(output, fieldnames=['filename', 'confidence'])
                writer.writeheader()
                writer.writerows(rows[-10:])
            temporary.replace(root / 'images.csv')
    except Exception:
        app.logger.exception('Detection saved, but legacy logs could not be updated')
    # Find by key rather than assuming a delayed upload is the newest event.
    with connect(app.config['DATABASE']) as connection:
        row = dict(connection.execute('SELECT * FROM detections WHERE event_key = ?', (event_key,)).fetchone())
    socketio.emit('detection_update', serialize(row))
    return jsonify(message='Detection stored', event=serialize(row)), 201


@app.get('/static/<path:filename>')
def serve_static(filename):
    return send_from_directory(Path(app.config['DATA_DIR']) / 'static', filename)


@app.get('/api/detection')
def latest_detection():
    rows, _, _ = list_detections({}, 1, 0, app.config['DATABASE'])
    if not rows:
        return jsonify(error='No detections stored yet'), 404
    event = serialize(rows[0])
    return jsonify(image=event['image_url'], threat=event['animal'], confidence=event['confidence'], deterrentActive='Unconfirmed')


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO)
    socketio.run(app, host='127.0.0.1', port=int(os.environ.get('PORT', '5000')),
        debug=False, use_reloader=False, allow_unsafe_werkzeug=True)
