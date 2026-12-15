// Custom themes are validated by one schema on both sides: customThemesError in
// static/js/theme/tokens.js (browser) and custom_themes_error in
// src/theme_schema.py (server), which reads the generated schema.json. Both run
// over tests/themes_schema_cases.json and must give the listed answer, word for word.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { customThemesError, themeSchema } from '../static/js/theme/tokens.js';
import { BACKGROUNDS } from '../static/js/graphics/backgrounds/registry.js';

const CASES = JSON.parse(fs.readFileSync('tests/themes_schema_cases.json', 'utf8'));
const PATTERN_IDS = new Set(['none', ...BACKGROUNDS.map(entry => entry.id)]);

// The server module, in a process that sees only throwaway directories.
function serverAnswers(cases, schemaFile = '') {
  const python = process.env.OPENCLANK_TEST_PYTHON || path.join(os.homedir(), '.cache/openclank-devtools/s14-runtime-2026-11-06/bin/python');
  assert.ok(fs.existsSync(python), `Python for the server half not found at ${python}; set OPENCLANK_TEST_PYTHON`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'themes-schema-'));
  try {
    const env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch, LANG: 'C.UTF-8', PYTHONPATH: '.', PYTHONDONTWRITEBYTECODE: '1',
      PYTHON_DOTENV_DISABLED: '1', OPEN_CLANK_DATA_DIR: `${scratch}/d`, ODYSSEUS_DATA_DIR: `${scratch}/d`, XDG_CONFIG_HOME: `${scratch}/c`,
      XDG_DATA_HOME: `${scratch}/s`, XDG_CACHE_HOME: `${scratch}/k`, DATABASE_URL: `sqlite:///${scratch}/app.db`, FM_DB_PATH: `${scratch}/fm.db`,
      OPEN_CLANK_MEMERY_DB_PATH: `${scratch}/fm.db` };
    const program = `import json, os, sys
from types import SimpleNamespace
from src import theme_schema, background_registry
if sys.argv[1]:
    theme_schema.SCHEMA_FILE = sys.argv[1]
    theme_schema.SCHEMA = theme_schema._load()
cases = json.load(sys.stdin)
out = {"schema": theme_schema.SCHEMA, "patterns": sorted(background_registry.PATTERN_IDS),
    "errors": [theme_schema.custom_themes_error(case["catalogue"], background_registry.PATTERN_IDS) for case in cases]}
if not sys.argv[1]:
    # The same cases through PUT /api/prefs/custom-themes, against a preference file in the scratch directory.
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import routes.prefs_routes as prefs_routes
    prefs_routes.PREFS_FILE = os.path.join(os.environ["TMPDIR"], "prefs.json")
    prefs_routes.binder_owner = lambda _request: ("alice", "account-1")
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(users={"alice": {}}, login_theme_owner=lambda: "alice", is_account_lifecycle_fenced=lambda _user: False)
    app.include_router(prefs_routes.setup_prefs_routes())
    http = TestClient(app)
    out["route"] = []
    for case in cases:
        response = http.put("/api/prefs/custom-themes", json={"value": case["catalogue"], "expected_account_id": "account-1"})
        out["route"].append([response.status_code, response.json().get("detail", ""), http.get("/api/prefs/custom-themes").json()["value"]])
print(json.dumps(out))`;
    const run = spawnSync(python, ['-B', '-c', program, schemaFile], { env, input: JSON.stringify(cases), encoding: 'utf8' });
    assert.equal(run.status, 0, `server half failed: ${run.stderr.slice(-1200)}`);
    return JSON.parse(run.stdout.trim().split('\n').pop());
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

test('browser and server refuse and accept the same custom themes, for the same reason', () => {
  const server = serverAnswers(CASES);
  assert.deepEqual(server.schema, themeSchema(), 'the server reads the schema the browser module defines');
  assert.deepEqual(server.patterns, [...PATTERN_IDS].sort(), 'both sides know the same background ids');
  CASES.forEach((item, at) => {
    assert.equal(customThemesError(item.catalogue, PATTERN_IDS), item.error, `browser: ${item.id}`);
    assert.equal(server.errors[at], item.error, `server: ${item.id}`);
  });
  assert.ok(CASES.filter(item => item.error).length >= 25 && CASES.filter(item => !item.error).length >= 4, 'the list has refused and accepted cases');
});

test('the custom theme route stores a valid catalogue and refuses an invalid one without changing what is stored', () => {
  const { route } = serverAnswers(CASES);
  let stored = null;
  CASES.forEach((item, at) => {
    const [status, detail, value] = route[at];
    if (item.error) {
      assert.equal(status, 422, `refused: ${item.id}`);
      if (typeof item.catalogue === 'object' && !Array.isArray(item.catalogue)) assert.equal(detail, `Invalid custom theme: ${item.error}`, item.id);
    } else {
      assert.equal(status, 200, `stored: ${item.id}`);
      stored = item.catalogue;
    }
    assert.deepEqual(value, stored, `stored value after: ${item.id}`);
  });
});

test('an unreadable schema refuses every custom theme on the server', () => {
  const server = serverAnswers(CASES.filter(item => !item.error && Object.keys(item.catalogue).length), '/nonexistent/schema.json');
  assert.ok(server.errors.length >= 3 && server.errors.every(Boolean), `every theme refused: ${JSON.stringify(server.errors)}`);
});
