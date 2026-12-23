export function createJournalDocuments({ loadPage, render, isCurrent }) {
  let record = null;

  function get(binder, { hidden, sort }) {
    const key = JSON.stringify([binder.accountId, binder.workspace, binder.catalogRevision,
      binder.descriptor.id, binder.descriptor.revision, binder.descriptor.source, hidden, sort]);
    if (record?.key === key) {
      record.binder = binder;
      return record;
    }

    const page = { key, binder, docs:[], loading:false, error:null, cursor:null, snapshot:null, updates:new Map(), stale:false, more };
    record = page;
    const current = () => record === page && isCurrent(page.binder);

    async function more() {
      if (page.loading || !current()) return;
      page.loading = true;
      page.error = null;
      try {
        // A locally saved head invalidates server pagination. Rebuild the
        // loaded prefix on the next explicit More, never on the save itself.
        const previousCount = page.stale ? page.docs.length : 0;
        if (page.stale) { page.cursor = null; page.snapshot = null; page.stale = false; }
        do {
          const response = await loadPage(page.binder, { cursor:page.cursor, snapshot:page.snapshot, hidden, sort });
          if (!current()) return;
          if (response?.projection !== 'metadata' || !Array.isArray(response.docs) || !response.snapshot) {
            throw new Error('Journal page metadata is unavailable.');
          }
          page.docs = page.cursor ? [...page.docs, ...response.docs] : response.docs;
          page.cursor = response.next_cursor || null;
          page.snapshot = response.snapshot;
          if (!response.docs.length) break;
        } while (page.cursor && page.docs.length <= previousCount && page.docs.length);
        for (const row of page.docs) {
          const update = page.updates.get(row.id);
          if (update) Object.assign(row, update);
        }
        page.stale = page.updates.size > 0 && !!page.cursor;
        page.updates.clear();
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

  // A body save changes the revision, not binder membership. Keep the
  // explorer mounted, including its expanded folders and scroll position.
  function updateRow(doc) {
    if (!record || !isCurrent(record.binder)) return;
    const row = record.docs.find(item => item.id === doc.id);
    if (row) {
      row.head = doc.head;
      if (doc.updatedAt != null) row.updatedAt = doc.updatedAt;
    }
    if (record.loading) record.updates.set(doc.id, { head:doc.head, updatedAt:doc.updatedAt });
    if (record.cursor) record.stale = true;
  }

  return { get, updateRow, invalidate:() => { record = null; } };
}
