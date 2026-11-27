"""Detection storage and read-only dashboard queries. All SQL values are bound."""
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent / 'detections.db'
SCHEMA_LOCK = threading.RLock()


@contextmanager
def connect(db_path=None):
    path = db_path if db_path is not None else DB_PATH
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database(db_path=None):
    with SCHEMA_LOCK, connect(db_path) as connection:
        connection.execute('''CREATE TABLE IF NOT EXISTS detections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_key TEXT NOT NULL UNIQUE,
            animal TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            confidence REAL NOT NULL,
            image_path TEXT NOT NULL
        )''')
        connection.execute('CREATE INDEX IF NOT EXISTS detections_timestamp ON detections(timestamp)')
        columns = {row['name'] for row in connection.execute('PRAGMA table_info(detections)')}
        # Additive migration: keep Parth's existing events and unique event keys.
        for name, definition in [('review_status', "TEXT NOT NULL DEFAULT 'pending'"),
                                 ('review_note', "TEXT NOT NULL DEFAULT ''"),
                                 ('reviewed_at', 'TEXT')]:
            if name not in columns:
                connection.execute(f'ALTER TABLE detections ADD COLUMN {name} {definition}')



def save_detection(event_key, animal, timestamp, confidence, image_path, db_path=None):
    initialize_database(db_path)
    with connect(db_path) as connection:
        result = connection.execute('''INSERT INTO detections
            (event_key, animal, timestamp, confidence, image_path)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT(event_key) DO NOTHING''',
            (event_key, animal, timestamp, confidence, image_path))
        return result.rowcount == 1


def detection_exists(event_key, db_path=None):
    initialize_database(db_path)
    with connect(db_path) as connection:
        return connection.execute('SELECT 1 FROM detections WHERE event_key = ?', (event_key,)).fetchone() is not None


def where_clause(filters):
    clauses, values = [], []
    if filters.get('q'):
        clauses.append('(animal LIKE ? ESCAPE \'\\\' OR review_note LIKE ? ESCAPE \'\\\' OR timestamp LIKE ? ESCAPE \'\\\')')
        query = filters['q'].replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        values.extend([f'%{query}%'] * 3)
    if filters.get('animal'):
        clauses.append('lower(animal) = lower(?)')
        values.append(filters['animal'])
    if filters.get('review'):
        clauses.append('review_status = ?')
        values.append(filters['review'])
    if filters.get('confidence') is not None:
        clauses.append('confidence >= ?')
        values.append(filters['confidence'])
    if filters.get('since'):
        clauses.append('julianday(timestamp) >= julianday(?)')
        values.append(filters['since'])
    if filters.get('until'):
        clauses.append('julianday(timestamp) < julianday(?)')
        values.append(filters['until'])
    return (' WHERE ' + ' AND '.join(clauses) if clauses else ''), values


def list_detections(filters, limit=25, offset=0, db_path=None):
    initialize_database(db_path)
    where, values = where_clause(filters)
    with connect(db_path) as connection:
        total = connection.execute('SELECT count(*) FROM detections' + where, values).fetchone()[0]
        rows = connection.execute('SELECT * FROM detections' + where +
            ' ORDER BY julianday(timestamp) DESC, id DESC LIMIT ? OFFSET ?', [*values, limit, offset]).fetchall()
        animals = [row[0] for row in connection.execute('SELECT DISTINCT animal FROM detections ORDER BY animal')]
    return [dict(row) for row in rows], total, animals


def summary(since, db_path=None):
    initialize_database(db_path)
    with connect(db_path) as connection:
        total = connection.execute('SELECT count(*) FROM detections').fetchone()[0]
        recent = connection.execute('''SELECT count(*) AS count,
            sum(CASE WHEN lower(animal) = 'bear' THEN 1 ELSE 0 END) AS bears,
            avg(confidence) AS confidence FROM detections
            WHERE julianday(timestamp) >= julianday(?)''', (since,)).fetchone()
        reviews = connection.execute("SELECT sum(review_status = 'pending') AS pending, sum(review_status != 'pending') AS reviewed, sum(review_status = 'confirmed_bear') AS confirmed FROM detections").fetchone()
        activity = connection.execute('''SELECT strftime('%Y-%m-%dT%H:00:00Z', timestamp) AS hour,
            count(*) AS count FROM detections WHERE julianday(timestamp) >= julianday(?)
            GROUP BY hour ORDER BY hour''', (since,)).fetchall()
    return {'total': total, 'last24h': recent['count'], 'bearLast24h': recent['bears'] or 0,
        'pendingReview': reviews['pending'] or 0, 'reviewed': reviews['reviewed'] or 0,
        'confirmedBears': reviews['confirmed'] or 0,
        'averageConfidence': recent['confidence'], 'activity': [dict(row) for row in activity]}


def save_review(event_id, verdict, note, reviewed_at, db_path=None):
    initialize_database(db_path)
    with connect(db_path) as connection:
        result = connection.execute("""UPDATE detections SET review_status = ?,
            review_note = ?, reviewed_at = ? WHERE id = ?""",
            (verdict, note, reviewed_at, event_id))
        if not result.rowcount:
            return None
        return dict(connection.execute('SELECT * FROM detections WHERE id = ?', (event_id,)).fetchone())
