// The input-context registry must not keep a menu or pane that a re-render
// discarded without unregistering it (it kept the whole discarded Orb shell alive).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getInputContextEntry, getInputContextStats, pruneDetachedInputContexts,
  registerInputContext, resetInputContextsForTests,
} from '../static/js/copal/inputContext.js';

const element = (name, parentNode = null) => ({ nodeName:name, parentNode, isConnected:true, contains(node) { return node === this; }, closest() { return null; } });
const menuContext = id => ({ windowId:id, paneId:id, modalId:id, blockingModal:true });

test('a discarded menu leaves the registry after the next registration', async () => {
  resetInputContextsForTests();
  const root = element('div');
  const closeWindow = registerInputContext(root, { windowId:'orb', paneId:'orb:body' });
  const discarded = element('details', root);
  registerInputContext(discarded, menuContext('menu:1'));
  assert.equal(getInputContextStats().registered, 2);

  // Close: the window keeps its children for the reopen. Then a render replaces the menu.
  closeWindow();
  discarded.isConnected = false; discarded.parentNode = null;
  registerInputContext(root, { windowId:'orb', paneId:'orb:body' });
  const current = element('details', root);
  registerInputContext(current, menuContext('menu:2'));
  await Promise.resolve();

  assert.equal(getInputContextEntry(discarded), null, 'the discarded menu is still registered');
  assert.equal(getInputContextStats().registered, 2, 'only the window and its current menu stay registered');
  assert.ok(getInputContextEntry(current), 'the attached menu keeps its registration');
});

test('the sweep keeps attached elements and elements that do not report a connection state', () => {
  resetInputContextsForTests();
  const root = element('div');
  registerInputContext(root, { windowId:'orb', paneId:'orb:body' });
  const fake = { nodeName:'main', contains(node) { return node === this; }, closest() { return null; } };
  registerInputContext(fake, { windowId:'orb', paneId:'pane' });
  assert.equal(pruneDetachedInputContexts(), 0);
  assert.equal(getInputContextStats().registered, 2);
});
