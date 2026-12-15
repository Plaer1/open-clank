// The workspace layout owns tab identity and order. Browser instances and
// their authorized resources stay in memory, scoped to the Editor window.
export function createEditorFilesTabs({ h, parentWindow, isVisible, focusTab, closeTab, onActive }) {
  const tabs = new Map();
  let active = null;
  const visible = tab => tab.shown && tab.element.isConnected && isVisible();

  function panel(id) {
    if (tabs.has(id)) return tabs.get(id).element;
    const element = h('section', {
      class:'copal-editor-files-tab-panel', 'data-editor-files-panel':id, role:'tabpanel', 'aria-label':'Files',
    });
    const tab = { id, element, browser:null, ready:false, opening:null, shown:false, epoch:0 };
    tabs.set(id, tab);
    for (const type of ['pointerdown', 'focusin']) {
      element.addEventListener(type, () => { if (active !== tab) focusTab(id); }, { capture:true });
    }
    return element;
  }

  async function open(tab) {
    if (!visible(tab)) return null;
    if (tab.ready) return tab.browser;
    if (tab.opening) {
      const previous = tab.opening;
      const browser = await previous.promise;
      return browser || (previous.epoch !== tab.epoch && visible(tab) ? open(tab) : null);
    }
    const epoch = tab.epoch;
    const current = () => visible(tab) && tab.epoch === epoch;
    const opening = { epoch, promise:null };
    tab.opening = opening;
    opening.promise = (async () => {
      try {
        if (!tab.browser) {
          const { createFilesBrowser } = await import('../files.js');
          if (!current()) return null;
          tab.browser = createFilesBrowser({
            id:tab.id, container:tab.element, parentWindow, isVisible:() => visible(tab),
            editorNavigation:{host:null, toggle:null},
            onClose:() => closeTab(tab.id),
          });
        }
        await tab.browser.open({focus:active === tab});
        if (!current()) return null;
        tab.ready = true;
        if (active === tab) onActive(tab.id, tab.browser);
        return tab.browser;
      } catch (error) {
        if (current()) parentWindow.setStatus(error.message || 'Could not open Files.', true);
        return null;
      } finally {
        if (tab.opening === opening) tab.opening = null;
      }
    })();
    return opening.promise;
  }

  function sync(id, windowVisible = isVisible()) {
    const next = windowVisible && tabs.get(id)?.element.isConnected ? tabs.get(id) : null;
    const previous = active;
    active = next;
    // A split can be on screen while another group owns keyboard focus.
    // Reconcile actual mounted bodies independently of the focused tab.
    for (const tab of tabs.values()) {
      const shown = windowVisible && tab.element.isConnected;
      if (tab.shown === shown) continue;
      tab.shown = shown;
      if (!shown) {
        tab.epoch += 1;
        tab.browser?.deactivate?.();
      } else if (tab !== next) {
        if (tab.ready) tab.browser.resume?.();
        else void open(tab);
      } else if (tab.ready) tab.browser.resume?.();
    }
    if (previous !== next) {
      if (next?.ready) next.browser.activate();
      onActive(next?.id || null, next?.ready ? next.browser : null);
    }
    return next ? open(next) : Promise.resolve(null);
  }

  function retain(ids) {
    if (active && !ids.has(active.id)) sync(null);
    for (const [id, tab] of tabs) {
      if (ids.has(id)) continue;
      tabs.delete(id);
      tab.browser?.dispose();
      tab.element.remove();
    }
  }

  return {
    panel, sync, retain, suspend:() => sync(null,false),
    get activeBrowser() { return active?.ready && visible(active) ? active.browser : null; },
    dispose() { retain(new Set()); },
  };
}
