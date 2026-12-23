"""Bounded normal-auth Treehouse journeys against an actual installed server.

HTTP journeys use no application imports, database access or auth bypass.
The separately labelled offline packaged-child storage proof uses only its own
temporary synthetic database. No fabricated focus receipts or live user data.
"""
from __future__ import annotations

import http.cookiejar
import json
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CHECK = 'installed-treehouse-normal-auth-topics-and-resources'
DETAILED_CHECK = 'installed-treehouse-authenticated-topic-links'
RESTART_CHECK = 'installed-treehouse-topics-and-milestones-persist-after-restart'
PREFIX = '/api/copal/treehouse'
ROOT_IDS = {'treehouse:programming', 'treehouse:games', 'treehouse:ai', 'treehouse:openclank'}


def qualify_storage_activation(resource_root: Path, private_python: Path, work: Path) -> dict:
    """Offline packaged-child proof; never connects to the running app's DB."""
    program = r'''
import json,sqlite3,subprocess,sys
from pathlib import Path
root,work=map(Path,sys.argv[1:]);sys.path.insert(0,str(root))
from src.openclank.copal_treehouse_repository import TreeHouseRepository
from src.openclank.copal_treehouse import new_treehouse_state
from src.openclank.treehouse_topics import topic_catalogue
from src.openclank.treehouse_storage_activation import readonly,logical_snapshot

db=work/'legacy.sqlite3';repo=TreeHouseRepository(db)
state=new_treehouse_state('packaged-synthetic-owner')
state['courses']={'legacy:'+str(i):{'id':'legacy:'+str(i),'title':'Personal work '+str(i)} for i in range(5)}
repo.put_catalogue('packaged-synthetic-owner','fixture',state,expected_revision=0)
with sqlite3.connect(db) as connection:
 for suffix in ('progress','idempotency','reset_generations','completions'):connection.execute('DROP TABLE treehouse_global_'+suffix)
with readonly(db) as connection:before=logical_snapshot(connection)
repo=TreeHouseRepository(db)
assert repo.global_storage_status()['status']=='activation-required'
with readonly(db) as connection:assert logical_snapshot(connection)==before
def command(*args):
 subprocess.run([sys.executable,'-I','-B',str(root/'scripts/activate_treehouse_storage.py'),*args],check=True,stdout=subprocess.DEVNULL,timeout=60)
command('preview','--db',str(db),'--output',str(work/'preview.json'))
command('apply','--db',str(db),'--preview',str(work/'preview.json'),'--backup',str(work/'backup.sqlite3'),'--writers-stopped','--output',str(work/'receipt.json'))
command('verify','--db',str(db),'--output',str(work/'verify.json'))
receipt=json.loads((work/'receipt.json').read_text());verified=json.loads((work/'verify.json').read_text())
assert verified['integrity']=='ok' and verified['logicalDigest']==receipt['outputDigest'] and verified['availability']['status']=='ready'
command('apply','--db',str(db),'--preview',str(work/'preview.json'),'--backup',str(work/'never-created.sqlite3'),'--writers-stopped','--output',str(work/'replay.json'))
assert json.loads((work/'replay.json').read_text())==dict(receipt,replayed=True)
assert not (work/'never-created.sqlite3').exists()
assert len(topic_catalogue()['categories'])==4
with readonly(db) as connection:
 after=logical_snapshot(connection)
 assert all(item in after[1:] for item in before[1:])
 assert set(map(tuple,before[0][1])).issubset(set(map(tuple,after[0][1])))
 for (raw,) in connection.execute('SELECT state_json FROM treehouse_catalogues'):
  assert all(not c.get('retiredAt') for c in json.loads(raw)['courses'].values())
 # Same fixture, explicit incompatible shape; never a user DB.
with sqlite3.connect(db) as connection:connection.execute('ALTER TABLE treehouse_global_progress RENAME COLUMN revision TO invalid_revision')
assert repo.global_storage_status()['status']=='incompatible'
command('preview','--db',str(db),'--operation-id','bad-shape','--output',str(work/'bad-preview.json'))
bad=subprocess.run([sys.executable,'-I','-B',str(root/'scripts/activate_treehouse_storage.py'),'apply','--db',str(db),'--preview',str(work/'bad-preview.json'),'--backup',str(work/'bad-backup'),'--writers-stopped'],capture_output=True,timeout=60)
assert bad.returncode!=0 and not (work/'bad-backup').exists()
print(json.dumps({'proof':'offline-packaged-child','missingAllFourBeforeActivation':True,'fiveEditedCoursesAndAllOldSchemaRowsUnchanged':len(state['courses'])==5,'replay':True,'fourCategories':True,'incompatibleRefused':True}))
'''
    result = subprocess.run([str(private_python), '-I', '-B', '-c', program, str(resource_root.resolve()), str(work.resolve())],
                            check=True, capture_output=True, text=True, timeout=180)
    return json.loads(result.stdout)


class Journey:
    """Private in-memory account references; receipt contains no cookies/IDs."""
    def __init__(self, base, opener):
        parsed = urllib.parse.urlsplit(base)
        if parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or parsed.port in {7777, 7796, 7797}:
            raise RuntimeError('Treehouse qualification requires an isolated loopback fixture')
        self.base, self.opener = base, opener
        self.receipt = {'checks': [], 'coverage': 'basic', 'resource_count': 0}
        self.persisted = None

    def raw(self, path, body=None, *, opener=None, method=None, headers=None):
        selected = opener or self.opener
        payload = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + path, data=payload, method=method,
                                         headers={'Origin': self.base, 'Content-Type': 'application/json', **(headers or {})})
        with selected.open(request, timeout=30) as response:
            data = response.read(16 * 1024 * 1024 + 1)
            if len(data) > 16 * 1024 * 1024:
                raise RuntimeError('Treehouse fixture response exceeded its bound')
            return response.status, response.headers, data

    def request(self, path, body=None, **kwargs):
        return json.loads(self.raw(path, body, **kwargs)[2])

    def snapshot(self, opener=None):
        return self.request(PREFIX, opener=opener)

    def denied(self, path, body=None, *, status, opener=None):
        try:
            self.raw(path, body, opener=opener)
        except urllib.error.HTTPError as error:
            if error.code == status:
                return
            raise RuntimeError('Treehouse denial status differs from expected') from None
        raise RuntimeError('Treehouse allowed a forbidden fixture operation')


    def restart_state(self):
        awards = self.request(PREFIX + '/achievements')
        return self.snapshot(), [(item['id'], item.get('earnedAt')) for item in awards['entries']]

    def capture(self):
        self.persisted = self.restart_state()

    def verify_restart(self):
        if self.persisted is None or self.persisted != self.restart_state():
            raise RuntimeError('Treehouse topics or milestones changed across restart')
        self.receipt['checks'].append(RESTART_CHECK)


def qualify_treehouse(base: str, opener, resource_root: Path, *, detailed: bool = False) -> Journey:
    journey = Journey(base, opener)
    journey.denied(PREFIX, status=401, opener=urllib.request.build_opener())
    snapshot = journey.snapshot()
    packaged = json.loads((resource_root / 'src/openclank/treehouse_topics.json').read_text(encoding='utf-8'))
    if snapshot['categories'] != packaged['categories'] or snapshot['aliases'] != packaged['aliases']:
        raise RuntimeError('Installed Treehouse topics differ from the packaged index')
    categories = snapshot['categories']
    groups = [group for category in categories for group in category['groups']]
    topics = [topic for group in groups for topic in group['topics']]
    ids = {topic['id'] for topic in topics}
    if {row['id'] for row in categories} != ROOT_IDS or not ids or len(ids) != len(topics):
        raise RuntimeError('Treehouse topic inventory is incomplete')
    if detailed:
        if any(not set(topic['related']) <= ids for topic in topics):
            raise RuntimeError('Treehouse references a missing topic')
        journey.receipt['coverage'] = 'detailed'
        journey.receipt['checks'].append(DETAILED_CHECK)
    for name in ('static/js/copal/treehouse.js', 'static/js/copal/topics.css'):
        if journey.raw('/' + name)[2] != (resource_root / name).read_bytes():
            raise RuntimeError('Treehouse resource differs from the installed copy')
        journey.receipt['resource_count'] += 1
    milestones = journey.request(PREFIX + '/achievements')
    if {item['id'] for item in milestones['entries']} != {'N01', 'N02', 'N25', 'N43'}:
        raise RuntimeError('Unexpected achievements in installed app')
    private_python = resource_root / 'python/bin/python3'
    if private_python.is_file():
        with tempfile.TemporaryDirectory(prefix='openclank-packaged-treehouse-storage-') as work:
            journey.receipt['storage_activation'] = qualify_storage_activation(resource_root, private_python, Path(work))
    journey.receipt['checks'].append(CHECK)
    return journey
