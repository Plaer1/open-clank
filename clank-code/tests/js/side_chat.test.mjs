import assert from 'node:assert/strict';
import { sideAnchor, questionMath, waitForQuestion } from '../../static/js/workerChat.js';

const question = {session_id:'s', request_id:'ask', turn_id:'one', revision:2};
let calls = 0;
assert.equal(await waitForQuestion(question, async () => ++calls === 1 ? null : question, () => true), true);
assert.equal(calls, 2);
assert.equal(await waitForQuestion(question, async () => ({...question, revision:3}), () => true), false);
assert.equal(await waitForQuestion(question, async () => question, () => false), false);
assert.equal(questionMath('price five, $\frac{1}{2}$'), 'price five, $\\frac{1}{2}$');
assert.equal(questionMath('`$\frac{1}{2}$`'), '`$\frac{1}{2}$`');
assert.equal(questionMath('\\frac outside'), '\\frac outside');
assert.equal(sideAnchor({isCollapsed:true}), null);
