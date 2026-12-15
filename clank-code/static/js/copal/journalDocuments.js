export function createJournalDocuments({ loadPage, render, isCurrent }) {
  let record = null;

  function get(binder, { hidden, sort }) {
    const key = JSON.stringify([binder.accountId, binder.workspace, binder.catalogRevision,
      binder.descriptor.id, binder.descriptor.revision, binder.descriptor.source, hidden, sort]);
    if (record?.key === key) {
      record.binder = binder;
      return record;
    }

    const page = { key, binder, docs:[], loading:false, error:null, cursor:null, snapshot:null, more };
    record = page;
    const current = () => record === page && isCurrent(page.binder);

    async function more() {
      if (page.loading || !current()) return;
      page.loading = true;
      page.error = null;
      try {
        const response = await loadPage(page.binder, { cursor:page.cursor, snapshot:page.snapshot, hidden, sort });
        if (!current()) return;
        if (response?.projection !== 'metadata' || !Array.isArray(response.docs) || !response.snapshot) {
          throw new Error('Journal page metadata is unavailable.');
        }
        page.docs = page.cursor ? [...page.docs, ...response.docs] : response.docs;
        page.cursor = response.next_cursor || null;
        page.snapshot = response.snapshot;
      } catch (error) {
        if (!current()) return;
        if (error?.status === 409) {
          page.cursor = null;
          page.snapshot = null;
        }
        page.error = error;
      } finally {
        page.loading = false;
        if (current()) render();
      }
    }

    void more();
    return page;
  }

  return { get, invalidate:() => { record = null; } };
}
