function node(tag, text) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  return element;
}

function button(text, run) {
  const element = node('button', text);
  element.type = 'button';
  element.addEventListener('click', run);
  return element;
}

const stateText = {
  partial:'Some plan evidence is unavailable.',
  no_plan:'No approved workspace plan.',
  no_assignment:'No current assignment. Open the metaplan to see its slices.',
  multiple_assignments:'Multiple assignments are open. Select a worker or read the metaplan.',
  complete:'Recorded assignments are complete.',
  paused:'Parked by the owner.',
  blocked:'The task is blocked.',
  current:'Current recorded assignment.',
};
const issueText = {
  blocked_task:'Blocked task',
  stale_assignment:'Stale assignment',
  acceptance_unavailable:'Structured acceptance criteria unavailable',
  pending_scope_revision:'Plan revision awaiting approval',
  unverified_output:'Unverified output',
  reported_completion_with_unverified_output:'Reported completion with unverified output',
  deferral:'Deferral',
  shortcut:'Accepted shortcut',
  redeferral:'Deferred again',
  correction:'Correction',
  supersession:'Superseding decision',
  scope_request:'Scope revision request',
  check_skipped:'Skipped check',
};

export function mountWorkflowResume(container, {
  scope, path, signal, isCurrent, planDetails, drafts, openWorker, openTask, openHomework, openFile,
}) {
  const details = node('details');
  details.style.overflowWrap = 'anywhere';
  details.append(node('summary', 'Resume work'));
  const body = node('div');
  const review = node('details');
  review.append(node('summary', 'Review plan'));
  const issues = node('div');
  review.append(issues);
  details.append(body, review);
  container.append(details);

  const current = () => details.isConnected && !signal.aborted && isCurrent();
  async function call(query, options = {}) {
    const params = new URLSearchParams({workspace_id:scope.workspace, ...query});
    const response = await fetch('/api/orchestration/' + encodeURIComponent(scope.chat) + '/task-contributions?' + params, {
      credentials:'same-origin', cache:'no-store', signal, ...options,
    });
    if (!response.ok) throw new Error('Plan unavailable');
    const result = await response.json();
    if (!current() || result.hostChatID !== scope.chat || result.workspaceID !== scope.workspace) throw new Error('Plan changed');
    return result;
  }

  function exhibit(label, ref, revision) {
    return button(label, () => { if (current()) void openFile(ref, revision); });
  }

  function display(selected) {
    body.replaceChildren(node('p', stateText[selected.state] || stateText.partial));
    if (!selected.assignee || selected.metaplanPath !== path) {
      body.append(button('Open metaplan', () => {
        planDetails.open = true;
        planDetails.querySelector('summary')?.focus();
      }));
      return;
    }
    body.append(node('p', selected.slice + ' · ' + selected.taskRef.taskID),
      button('Open worker chat', () => openWorker(selected.assignee, selected.taskRef.sessionID)),
      button('Show task list', openTask),
      node('p', selected.objective), node('h4', 'Approved acceptance criteria'));
    const criteria = node('ul');
    for (const text of Object.values(selected.criteria)) criteria.append(node('li', text));
    body.append(criteria);
    if (selected.taskStatus === 'blocked') body.append(button('Open Homework', openHomework));
    if (selected.latestProgress?.source) {
      body.append(exhibit('Read latest recorded progress', selected.latestProgress.source.resourceRef, selected.latestProgress.source.revision));
    } else {
      body.append(node('p', 'No current qualified progress report.'));
    }
    if (selected.verification.length) {
      body.append(node('h4', 'Verification'));
      const list = node('ul');
      for (const check of selected.verification) {
        const item = node('li', selected.criteria[check.criterionID] + ' · ' + check.state);
        if (check.evidence?.resourceRef) item.append(' ', exhibit('Open evidence', check.evidence.resourceRef, check.evidence.revision));
        list.append(item);
      }
      body.append(list);
    }
    if (selected.partial) body.append(node('p', stateText.partial));
    if (!selected.checkpoint) body.append(node('p', 'No checkpoint for this assignment.'));

    const form = node('form');
    const park = node('details');
    park.append(node('summary', selected.checkpoint ? 'Edit checkpoint' : 'Park work'));
    const draft = drafts.get(selected.assignmentDigest) || {};
    const names = [['completed','Completed work'], ['unfinished','Unfinished work'], ['location','Location'], ['nextAction','Next action']];
    for (const [key, text] of names) {
      const label = node('label', text);
      const input = node('textarea');
      input.rows = 2;
      input.required = true;
      input.maxLength = 512;
      input.name = key;
      input.value = draft[key] ?? selected.checkpoint?.[key] ?? '';
      input.addEventListener('input', () => {
        draft[key] = input.value;
        drafts.set(selected.assignmentDigest, draft);
      });
      label.append(input);
      form.append(label);
    }
    const save = node('button', 'Save checkpoint');
    save.type = 'submit';
    const status = node('p');
    status.setAttribute('role', 'status');
    form.append(save, status);
    if (selected.checkpoint) {
      const summary = node('dl');
      for (const [key, text] of names) {
        const value = node('dd', selected.checkpoint[key]);
        value.style.overflowWrap = 'anywhere';
        summary.append(node('dt', text), value);
      }
      body.append(summary);
    }
    park.append(form);
    body.append(park);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!current()) return;
      save.disabled = true;
      form.querySelectorAll('textarea').forEach(input => { input.readOnly = true; });
      try {
        const payload = { ...Object.fromEntries(new FormData(form)), assignmentDigest:selected.assignmentDigest,
          checkpointRevision:selected.checkpointRevision };
        const result = await call({resume:'true'}, {method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
        drafts.delete(selected.assignmentDigest);
        display(result.resume);
        details.querySelector('summary')?.focus();
      } catch {
        if (current()) status.textContent = 'Checkpoint could not be saved. Your draft is still here.';
      } finally {
        form.querySelectorAll('textarea').forEach(input => { input.readOnly = false; });
        save.disabled = false;
      }
    });
  }

  let revision = 0;
  details.addEventListener('toggle', async () => {
    const request = ++revision;
    if (!details.open || !current()) {
      body.replaceChildren();
      review.open = false;
      return;
    }
    body.replaceChildren(node('p', 'Reading current assignment…'));
    try {
      const result = await call({resume:'true'});
      if (request === revision && current()) display(result.resume);
    } catch {
      if (request === revision && current()) body.replaceChildren(node('p', 'Resume work unavailable.'));
    }
  }, {signal});

  let reviewRevision = 0;
  async function loadReview(offset = 0) {
    const request = ++reviewRevision;
    issues.replaceChildren(node('p', 'Reading plan decisions…'));
    try {
      const result = await call({review:'true', offset});
      if (request !== reviewRevision || !review.open || !current()) return;
      const page = result.review;
      if (page.metaplanPath && page.metaplanPath !== path) throw new Error('Plan changed');
      const list = node('ul');
      for (const issue of page.items) {
        const item = node('li', issueText[issue.kind] || 'Recorded item');
        if (issue.change) item.append(node('p', issue.change));
        if (issue.reason) item.append(node('p', issue.reason));
        if (issue.status || issue.followUp) item.append(node('small', [issue.status, issue.followUp].filter(Boolean).join(' · ')));
        if (issue.source) item.append(' ', exhibit('Open decision ledger', issue.source, issue.sourceRevision));
        if (issue.taskID || issue.followUpTaskID) item.append(' ', button('Show task list', openTask));
        list.append(item);
      }
      issues.replaceChildren(list);
      if (!page.items.length) issues.prepend(node('p', page.state === 'unavailable' ? 'Plan decision ledger unavailable.' : 'No review items on this page.'));
      if (page.state === 'partial') issues.append(node('p', stateText.partial));
      if (page.nextOffset != null) issues.append(button('Next review page', () => loadReview(page.nextOffset)));
    } catch {
      if (request === reviewRevision && current()) issues.replaceChildren(node('p', 'Plan review unavailable.'));
    }
  }
  review.addEventListener('toggle', () => {
    if (review.open && current()) void loadReview();
    else {
      ++reviewRevision;
      issues.replaceChildren();
    }
  }, {signal});
}
