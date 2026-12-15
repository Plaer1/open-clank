import { filesFacadeClient } from '../filesFacadeClient.js';
import { filesBrowserResource, resolveEditorHostFolder } from './editorFilesBrowser.js';
import { createWindowNavigation } from './navigation.js';
import { normalizeAuthorizedResource } from './resourcePicker.js';
export function canonicalEditorResourceKey(value = {}, fallbackProvider = '') {
  // ResourceKey is owned by the Files selection model. Preserve its complete
  // account/workspace/provider identity and never stringify an object into the
  // ambiguous "[object Object]" form. A bare sealed ref is only a bounded
  // compatibility key for restored legacy state; it is revalidated through
  // the provider's exact authorized flow before use.
  if (typeof value === 'string' && value.trim()) return value.trim();
  const source = value && typeof value === 'object' ? value : { id:String(value || '') };
  const provider = String(source.provider || source.provider_id || fallbackProvider || '').trim();
  const account = String(source.accountId || source.account_id || source.owner || source.account || '').trim();
  const workspace = String(source.workspaceId || source.workspace_id || source.workspace || '').trim();
  const id = String(source.resourceId || source.resource_id || source.id || source.key || '').trim();
  if (!provider || !id) return '';
  const scope = [account, workspace].filter(Boolean).join('|');
  return `${scope ? `${scope}|` : ''}${provider}:${id}`;
}

export function createNotesResourceNavigation({
  state, context, bufferScope, currentScope, pickerScope, closeFolderWorkspace, persist, render
}) {
  function resourceNavigation(current = context()) {
    if (!current) return null;
    const scope = bufferScope(current);
    const scopeKey = scope ? `${scope.accountId}:${scope.workspace}:${scope.epoch}` : '';
    if (!current.noteResourceNavigation || current.noteResourceNavigationScope !== scopeKey) {
      current.noteResourceNavigation?.dispose?.();
      current.noteResourceNavigationScope = scopeKey;
      current.noteResourceNavigation = createWindowNavigation({
        scope:{ account:scope?.accountId || '', workspace:scope?.workspace || '' },
        restore:async entry => restoreResourceFolder(current, entry),
      });
    }
    return current.noteResourceNavigation;
  }

  async function restoreResourceFolder(current, entry) {
    const workspace = current?.noteWorkspace;
    const ref = String(entry?.resource?.ref || entry?.ref || '').trim();
    const generation = Number(state.filesGeneration || state.contextEpoch || 0);
    if (!workspace || !ref || current !== context() || (entry?.generation != null && Number(entry.generation) !== generation)) return false;
    return loadEditorResourceFolder(workspace, entry.resource || entry, { query:String(entry.query || ''), commitHistory:false });
  }

  function normalizedHostRelativePath(value) {
    if (typeof value !== 'string') return null;
    const relative = value;
    if (relative.length > 4096 || relative.startsWith('/') || /^[A-Za-z]:/.test(relative) || relative.includes('\\')) return null;
    if (!relative) return '';
    const parts = relative.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || /[\\\0]/.test(part))) return null;
    return parts.join('/');
  }

  function savedHostRelativePath(resource) {
    if (!resource || resource.provider !== 'host') return { present:false, path:'' };
    if (!Object.hasOwn(resource, 'workspaceRelativePath')) return { present:false, path:'' };
    const path = normalizedHostRelativePath(resource.workspaceRelativePath);
    if (path == null) throw new Error('Saved Host folder locator is invalid. Reopen it from Open Folder.');
    return { present:true, path };
  }

  function withHostRelativePath(resource, relativePath = '') {
    if (!resource || resource.provider !== 'host') return resource;
    const path = normalizedHostRelativePath(relativePath);
    if (path == null) throw new Error('Host folder locator is invalid.');
    return { ...resource, workspaceRelativePath:path };
  }

  function withHostChildRelativePath(parent, resource, rawName = resource?.name) {
    if (!parent || !resource || parent.provider !== 'host' || resource.provider !== 'host') return resource;
    const locator = savedHostRelativePath(parent);
    if (!locator.present) return resource;
    const parentPath = locator.path;
    const name = typeof rawName === 'string' ? rawName : String(resource.name || '');
    if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..') return resource;
    return { ...withHostRelativePath(resource, parentPath ? `${parentPath}/${name}` : name), name };
  }

  function isHostLocationsRoot(resource) {
    const kind = String(resource?.kind ?? resource?.resource?.kind ?? '').trim().toLowerCase();
    const provider = String(resource?.provider ?? resource?.resource?.provider ?? '').trim().toLowerCase();
    return provider === 'host' && kind === 'provider_root';
  }

  function revalidateSavedResourceRoot(workspace) {
    const current = context();
    const root = workspace?.left?.resourceRoot || workspace?.left?.folderWorkspaceRoot;
    const savedRoot = workspace?.left?.resourceRoot;
    const savedAnchor = workspace?.left?.folderWorkspaceRoot;
    const savedWorkspaceId = workspace?.left?.folderWorkspaceId;
    const savedBinder = workspace?.left?.binderContext;
    const requestEpoch = Number(current?.noteResourceRequestEpoch || 0);
    const stableKey = canonicalEditorResourceKey(root?.resourceKey || root?.ref || '', root?.provider || 'unknown');
    const scopeToken = currentScope();
    const generation = Number(state.filesGeneration || state.contextEpoch || 0);
    const validationKey = `${scopeToken}:${generation}:${stableKey}`;
    const sameValidationKey = current?.noteResourceRootValidationKey === validationKey;
    const sameInFlightValidation = sameValidationKey
      && current.noteResourceRootValidationController
      && current.noteResourceRootValidationWorkspace === workspace;
    if (!current || current.noteWorkspace !== workspace || !root?.ref) return Promise.resolve(false);
    if (sameInFlightValidation) return current.noteResourceRootValidationPromise || Promise.resolve(false);
    if (sameValidationKey && current.noteResourceRootReady === true) return Promise.resolve(true);
    current.noteResourceRootValidationController?.abort?.();
    const controller = new AbortController();
    const validationEpoch = Number(current.noteResourceRootValidationEpoch || 0) + 1;
    current.noteResourceRootValidationKey = validationKey;
    current.noteResourceRootValidationEpoch = validationEpoch;
    current.noteResourceRootValidationWorkspace = workspace;
    current.noteResourceRootValidationController = controller;
    current.noteResourceRootReady = false;
    current.noteResourceRootError = null;
    const validation = (async () => {
      const stillCurrent = () => !controller.signal.aborted && current === context()
        && current.noteWorkspace === workspace
        && current.noteResourceRootValidationWorkspace === workspace
        && current.noteResourceRootValidationKey === validationKey
        && current.noteResourceRootValidationEpoch === validationEpoch
        && scopeToken === currentScope()
        && generation === Number(state.filesGeneration || state.contextEpoch || 0)
        && workspace.left.resourceRoot === savedRoot && workspace.left.folderWorkspaceRoot === savedAnchor
        && workspace.left.folderWorkspaceId === savedWorkspaceId && workspace.left.binderContext === savedBinder && requestEpoch === Number(current.noteResourceRequestEpoch || 0);
      let renewedAnchor = workspace.left.folderWorkspaceRoot;
      try {
        let raw;
        let hostRelative = '';
        let hostWorkspaceId = '';
        let recoveredLocationError = null;
        const binder = workspace.left.binderContext;
        if (binder) {
          if (binder.accountId !== String(state.accountId || '') || binder.workspace !== String(state.workspace || '')) throw new Error('The saved Journal belongs to another account or workspace.');
          const resolved = await filesFacadeClient.resolveBinder(binder.descriptor.id, binder.catalogRevision, binder.descriptor, { signal:controller.signal });
          if (!stillCurrent()) return false;
          const anchor = normalizeAuthorizedResource(resolved.resource, { purpose:'folder', ...pickerScope() });
          if (anchor.resourceKey === root.resourceKey) raw = resolved.resource;
          else {
            const renewed = await filesFacadeClient.reissue(root.ref, { signal:controller.signal });
            if (!stillCurrent()) return false;
            const ref = renewed?.resource?.ref;
            if (!ref) throw new Error('The saved Journal folder is unavailable.');
            const revealed = await filesFacadeClient.reveal(ref, { signal:controller.signal });
            if (!stillCurrent()) return false;
            const ancestors = (revealed.ancestors || []).map(item => normalizeAuthorizedResource(item, { purpose:'folder', ...pickerScope() }));
            if (!ancestors.some(item => item.resourceKey === anchor.resourceKey)) throw new Error('The saved folder is no longer inside this Journal.');
            raw = (await filesFacadeClient.stat(ref, { signal:controller.signal }))?.resource;
          }
        } else if (root.provider === 'host') {
          const locator = savedHostRelativePath(root);
          hostWorkspaceId = String(workspace.left.folderWorkspaceId || '').trim();
          // The chosen Workspace has durable authority independent of a
          // transient Favorite/current-directory ref.
          if (hostWorkspaceId) {
            const response = await filesFacadeClient.workspaceResource(hostWorkspaceId, '', { signal:controller.signal });
            if (!stillCurrent()) return false;
            if (isHostLocationsRoot(response?.resource)) throw new Error('Host locations is browse-only. Choose a folder beneath it.');
            const anchor = normalizeAuthorizedResource(response?.resource, { purpose:'folder', ...pickerScope() });
            if (anchor.provider !== 'host' || anchor.kind !== 'folder' || !anchor.capabilities.children) throw new Error('Saved Host workspace root is no longer listable.');
            renewedAnchor = withHostRelativePath(anchor, '');
          }
          if (hostWorkspaceId && locator.present) {
            raw = locator.path === '' ? filesBrowserResource(renewedAnchor)
              : (await filesFacadeClient.workspaceResource(hostWorkspaceId, locator.path, { signal:controller.signal }))?.resource;
            hostRelative = locator.path;
          } else {
            try {
              const response = await filesFacadeClient.stat(root.ref, { signal:controller.signal });
              raw = response?.resource || response;
            } catch (error) {
              if (error?.name === 'AbortError' || !stillCurrent()) throw error;
              if (!hostWorkspaceId) {
                if (error?.code !== 'resource_ref_stale') throw error;
                raw = await resolveEditorHostFolder(filesFacadeClient, root, savedAnchor?.hostFolderTrail, controller.signal);
                if (!stillCurrent()) return false;
                if (!raw) {
                  closeFolderWorkspace(workspace);
                  return false;
                }
              } else {
                if (!renewedAnchor) throw error;
                // Restore the registered workspace when its previous outside folder is unavailable.
                recoveredLocationError = error;
                raw = filesBrowserResource(renewedAnchor); hostRelative = '';
              }
            }
          }
        } else {
          const renewed = await filesFacadeClient.reissue(root.ref, { signal:controller.signal });
          if (!stillCurrent()) return false;
          const ref = String(renewed?.resource?.ref || '').trim();
          if (!ref) throw new Error('Saved Editor folder is unavailable.');
          const stat = await filesFacadeClient.stat(ref, { signal:controller.signal });
          raw = stat?.resource || renewed.resource;
        }
        if (!stillCurrent()) return false;
        if (isHostLocationsRoot(raw)) throw new Error('Host locations is browse-only. Choose a folder beneath it.');
        let renewed = normalizeAuthorizedResource(raw, {
          purpose:'folder', parentRef:root.parentRef || null, ...pickerScope(),
        });
        if (renewed.provider === 'host' && (savedHostRelativePath(root).present || recoveredLocationError)) renewed = withHostRelativePath(renewed, hostRelative);
        if (renewed.kind !== 'folder' || renewed.capabilities.children !== true) throw new Error('Saved Editor folder is no longer listable.');
        const page = await filesFacadeClient.children(renewed.ref, {
          limit:200, query:recoveredLocationError ? '' : workspace.left.resourceQuery || '', signal:controller.signal,
          sort:{ key:'name', direction:'asc', directories_first:true },
        });
        if (!stillCurrent()) return false;
        workspace.left.resourceRoot = renewed;
        workspace.left.resourceRows = (page.entries || []).slice(0, 5001).map(item => {
          const child = normalizeAuthorizedResource(item, { purpose:'file', ...pickerScope(), parentRef:renewed.ref });
          return withHostChildRelativePath(renewed, child, item?.name ?? item?.display_name ?? item?.resource?.name);
        });
        if (savedAnchor?.resourceId && savedAnchor.resourceId === renewed.resourceId) {
          renewedAnchor = {...renewed, ...(savedAnchor.hostFolderTrail ? {hostFolderTrail:savedAnchor.hostFolderTrail} : {})};
        }
        if (renewedAnchor) workspace.left.folderWorkspaceRoot = renewedAnchor;
        if (recoveredLocationError) workspace.left.resourceQuery = '';
        workspace.left.resourceCursor = page.next_cursor || null;
        current.noteResourceRootValidationKey = `${scopeToken}:${generation}:${canonicalEditorResourceKey(renewed.resourceKey, renewed.provider)}`;
        current.noteResourceRootReady = true; current.noteResourceRootError = null;
        persist(true); render();
        if (recoveredLocationError && recoveredLocationError.code !== 'resource_ref_stale') current.window?.setStatus('The previous folder is unavailable. Showing the saved workspace.');
        return true;
      } catch (error) {
        if (error?.name === 'AbortError' || !stillCurrent()) return false;
        workspace.left.resourceRows = [];
        if (renewedAnchor) workspace.left.folderWorkspaceRoot = renewedAnchor;
        current.noteResourceRootReady = false;
        const message = error?.message || 'Saved Editor folder is unavailable.';
        current.noteResourceRootError = root.provider === 'host'
          ? `${message} Reopen it from Open Folder.`
          : message;
        persist(true); render();
        return false;
      } finally {
        if (current.noteResourceRootValidationController === controller) current.noteResourceRootValidationController = null;
      }
    })();
    current.noteResourceRootValidationPromise = validation;
    return validation;
  }

  // All Notes resource-folder transitions share one abortable transaction.
  // The sidebar changes only after the renewed ref, authoritative stat, and
  // first page have succeeded, so a failed child/up/search load cannot erase
  // the folder the user was viewing.
  async function loadEditorResourceFolder(workspace, requested, { query = '', cursor = null, append = false, commitHistory = true, establishWorkspace = false, pinOnOpen = null, pinWorkspaceId = '', signal = null } = {}) {
    const current = context();
    const requestedRef = String(requested?.ref || requested?.resourceRef || requested || '').trim();
    const registeredHostTarget = String(requested?.provider || '').toLowerCase() === 'host'
      && Boolean(String(workspace?.left?.folderWorkspaceId || '').trim());
    if (signal?.aborted || !current || !workspace || current.noteWorkspace !== workspace || (!requestedRef && !registeredHostTarget)) return false;
    // Explicit navigation supersedes any background saved-root renewal before
    // it can publish a stale listing into this workspace object.
    current.noteResourceRootValidationController?.abort?.();
    current.noteResourceRootValidationController = null;
    current.noteResourceRootValidationWorkspace = null;
    current.noteResourceRootValidationKey = null;
    current.noteResourceRootValidationEpoch = Number(current.noteResourceRootValidationEpoch || 0) + 1;
    current.noteResourceRequestController?.abort?.();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once:true });
    const epoch = Number(current.noteResourceRequestEpoch || 0) + 1;
    current.noteResourceRequestEpoch = epoch; current.noteResourceRequestController = controller;
    current.noteResourceLoading = true;
    const scope = currentScope();
    const priorRoot = workspace.left.resourceRoot;
    const priorRows = workspace.left.resourceRows || [];
    try {
      const requestedProvider = String(requested?.provider || workspace.left.resourceRoot?.provider || '').toLowerCase();
      const requestedLocator = requestedProvider === 'host' ? savedHostRelativePath(requested) : { present:false, path:'' };
      const registeredWorkspaceId = String(workspace.left.folderWorkspaceId || '').trim();
      const useRegisteredHost = requestedProvider === 'host' && !establishWorkspace && requestedLocator.present && registeredWorkspaceId;
      if (!requestedRef && !useRegisteredHost) throw new Error('Authorized folder reference is unavailable.');
      let raw;
      if (useRegisteredHost) {
        const response = await filesFacadeClient.workspaceResource(registeredWorkspaceId, requestedLocator.path, { signal:controller.signal });
        raw = response?.resource;
      } else if (requestedProvider === 'host') {
        const stat = await filesFacadeClient.stat(requestedRef, { signal:controller.signal });
        raw = stat?.resource || stat;
      } else {
        const renewed = await filesFacadeClient.reissue(requestedRef, { signal:controller.signal });
        const renewedRef = String(renewed?.resource?.ref || requestedRef).trim();
        const stat = await filesFacadeClient.stat(renewedRef, { signal:controller.signal });
        raw = stat?.resource || renewed?.resource || stat;
      }
      if (controller.signal.aborted || epoch !== current.noteResourceRequestEpoch || scope !== currentScope() || current !== context() || current.noteWorkspace !== workspace) return false;
      if (establishWorkspace && isHostLocationsRoot(raw)) throw new Error('Host locations is browse-only. Choose a folder beneath it.');
      let root = normalizeAuthorizedResource(raw, { purpose:'folder', parentRef:requested?.parentRef || requested?.parent_ref || null, ...pickerScope() });
      if (root.kind !== 'folder' || root.capabilities.children !== true) throw new Error('This authorized folder cannot be listed.');
      if (establishWorkspace && root.provider !== 'host') throw new Error('Choose a Host folder, or use Close Folder to return to available places.');
      if (root.provider === 'host' && (establishWorkspace || pinOnOpen || requestedLocator.present)) root = withHostRelativePath(root, establishWorkspace || pinOnOpen ? '' : requestedLocator.path);
      const registration = establishWorkspace
        ? await filesFacadeClient.workspace(root.ref, 'app_folder', { signal:controller.signal })
        : null;
      const workspaceId = String(registration?.workspace?.id || registration?.id || pinWorkspaceId).trim();
      if (establishWorkspace && !workspaceId) throw new Error('Host folder registration did not return a workspace.');
      if (workspaceId) {
        // Creating a Workspace can advance file-policy generation. Reacquire
        // its root through that Workspace before issuing children, so the
        // first listing carries a current generation-bound Host reference.
        const registeredRoot = await filesFacadeClient.workspaceResource(workspaceId, '', { signal:controller.signal });
        if (controller.signal.aborted || epoch !== current.noteResourceRequestEpoch || scope !== currentScope() || current !== context() || current.noteWorkspace !== workspace) return false;
        if (isHostLocationsRoot(registeredRoot?.resource)) throw new Error('Host locations is browse-only. Choose a folder beneath it.');
        root = normalizeAuthorizedResource(registeredRoot?.resource, { purpose:'folder', ...pickerScope() });
        if (root.kind !== 'folder' || root.capabilities.children !== true || root.provider !== 'host') throw new Error('Registered Host folder is no longer listable.');
        root = withHostRelativePath(root, '');
      }
      const page = await filesFacadeClient.children(root.ref, { limit:200, cursor, query:String(query || ''), signal:controller.signal, sort:{ key:'name', direction:'asc', directories_first:true } });
      if (controller.signal.aborted || epoch !== current.noteResourceRequestEpoch || scope !== currentScope() || current !== context() || current.noteWorkspace !== workspace) return false;
      const rows = (page.entries || []).map(item => {
        const child = normalizeAuthorizedResource(item, { purpose:'file', ...pickerScope(), parentRef:root.ref });
        return withHostChildRelativePath(root, child, item?.name ?? item?.display_name ?? item?.resource?.name);
      });
      if (pinOnOpen && !pinOnOpen()) return false;
      const seen = new Set(append ? priorRows.map(item => `${item.provider}:${item.resourceKey || item.ref}`) : []);
      const merged = append ? [...priorRows, ...rows.filter(item => { const key = `${item.provider}:${item.resourceKey || item.ref}`; if (seen.has(key)) return false; seen.add(key); return true; })] : rows;
      workspace.left.resourceRoot = root; workspace.left.resourceRows = merged.slice(0, 5001);
      workspace.left.resourceCursor = page.next_cursor || null; workspace.left.resourceQuery = String(query || '');
      if (establishWorkspace || pinOnOpen) {
        workspace.left.folderWorkspaceRoot = requested.hostFolderTrail && !workspaceId
          ? {...root, hostFolderTrail:requested.hostFolderTrail} : root;
        workspace.left.folderWorkspaceId = workspaceId;
        workspace.left.binderContext = null;
        workspace.left.copalWorkspacePinned = false;
        workspace.left.copalFolderRoot = [];
        workspace.left.folderWorkspaceExplicit = establishWorkspace;
        workspace.left.tab = 'files';
        resourceNavigation(current)?.reset?.();
      }
      const stableKey = canonicalEditorResourceKey(root.resourceKey || root.ref, root.provider || 'unknown');
      current.noteResourceRootValidationKey = `${scope}:${Number(state.filesGeneration || state.contextEpoch || 0)}:${stableKey}`;
      current.noteResourceRootValidationWorkspace = workspace;
      current.noteResourceRootReady = true; current.noteResourceRootError = null; current.noteResourceLoading = false;
      if (commitHistory) resourceNavigation(current)?.commit({ resource:root, query:String(query || ''), generation:Number(state.filesGeneration || state.contextEpoch || 0), scope:{ account:state.accountId || '', workspace:state.workspace || '' } });
      current.noteFilesExplorer?.sync?.();
      persist(true); render(); return true;
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted || epoch !== current.noteResourceRequestEpoch || scope !== currentScope() || current !== context() || current.noteWorkspace !== workspace) return false;
      current.noteResourceLoading = false; current.noteResourceRootError = error?.message || 'Folder listing failed.';
      // Keep the exact prior view on a failed transition.
      workspace.left.resourceRoot = priorRoot; workspace.left.resourceRows = priorRows;
      render();
      return false;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (current.noteResourceRequestController === controller) {
        current.noteResourceRequestController = null;
        current.noteResourceLoading = false;
      }
    }
  }

  return {
    savedHostRelativePath, withHostRelativePath, withHostChildRelativePath, isHostLocationsRoot,
    revalidateSavedResourceRoot, loadEditorResourceFolder,
  };
}
