const privilegeDisabled = new WeakMap();

export function setAgentComposerAccess(allowed) {
  document.querySelectorAll('.send-btn, #message').forEach(control => {
    if (!allowed) {
      if (!privilegeDisabled.has(control)) {
        privilegeDisabled.set(control, { disabled: control.disabled, inert: control.inert, title: control.title });
      }
      control.inert = true;
      control.disabled = true;
      control.title = 'Agent access is disabled for this account';
    } else if (privilegeDisabled.has(control)) {
      const saved = privilegeDisabled.get(control);
      control.inert = saved.inert;
      control.disabled = saved.disabled;
      control.title = saved.title;
      privilegeDisabled.delete(control);
    }
  });
}

// A self-service grant for the signed-in human administrator. Chat and Permissions
// share one in-flight change so neither can independently invert the other.
export function mountAdminAgentAccess() {
  const panels = [...document.querySelectorAll('[data-admin-agent-access]')];
  let account = '', enabled = false, permitted = false, busy = false, failed = false;
  let revision = 0;

  function render() {
    for (const panel of panels) {
      const composer = panel.dataset.adminAgentAccess === 'composer';
      panel.hidden = !account || (composer && permitted);
      const control = panel.querySelector('input, button');
      control.disabled = busy;
      if (!composer) control.checked = enabled;
      panel.querySelector('[data-agent-access-error]').hidden = !failed;
    }
  }

  function clear() {
    revision++;
    account = '';
    busy = failed = enabled = permitted = false;
    render();
  }

  function show(status) {
    account = status.authenticated && (status.is_admin || status.is_owner) && typeof status.admin_agent_access === 'boolean'
      ? status.account_id : '';
    enabled = status.admin_agent_access === true;
    permitted = status.privileges?.can_use_agent === true;
    render();
  }

  function updatePrivileges(owner, privileges, grant) {
    if (!account || owner !== account) return;
    permitted = privileges.can_use_agent === true;
    if (typeof grant === 'boolean') enabled = grant;
    render();
  }

  for (const panel of panels) {
    const control = panel.querySelector('input, button');
    control.addEventListener(control.type === 'checkbox' ? 'change' : 'click', async () => {
      if (panel.hidden || busy || !account || document.body.dataset.accountId !== account) return;
      const current = account, ticket = revision, desired = !enabled;
      const currentAccount = () => revision === ticket && account === current && document.body.dataset.accountId === current;
      busy = true;
      failed = false;
      render();
      try {
        const response = await fetch('/api/auth/agent-access', {
          method: 'PUT', credentials: 'same-origin',
          headers: {'Content-Type':'application/json', 'X-Openclank-Account':current},
          body: JSON.stringify({enabled:desired}),
        });
        if (!response.ok) throw new Error('Access change failed');
        const data = await response.json();
        if (!currentAccount()) return;
        if (data.account_id !== current || data.admin_agent_access !== desired || !data.privileges) throw new Error('Unconfirmed access change');
        document.dispatchEvent(new CustomEvent('openclank:account-privileges-changed', {
          detail: {accountId:current, privileges:data.privileges, adminAgentAccess:data.admin_agent_access},
        }));
        if (panel.dataset.adminAgentAccess === 'composer' && data.privileges.can_use_agent)
          document.getElementById('message')?.focus();
      } catch {
        if (currentAccount()) failed = true;
      } finally {
        if (currentAccount()) { busy = false; render(); }
      }
    });
  }
  return { clear, show, updatePrivileges };
}
