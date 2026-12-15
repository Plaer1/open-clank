// These adapters project model selections only. Never resolve config references, hooks or commands.
export const harnessNames = ['GitHub Copilot', 'OpenClaw', 'Codex', 'Claude Code', 'Hermes',
  'Letta Code', 'Empryo', 'OpenCode', 'MiMo Code', 'Pi'];

function scalar(value) {
  if (typeof value !== 'string' || !/^[\w.:/@+-]{1,180}$/.test(value)) return null;
  return value;
}

// Settings files use comments and trailing commas. Preserve JSON strings verbatim.
function jsonSettings(text) {
  const tokens = /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
  const cleaned = text.replace(tokens, token => token.startsWith('/') ? ' ' : token);
  return JSON.parse(cleaned.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token));
}

export function readHarnessModel(name, text) {
  if (!harnessNames.includes(name) || typeof text !== 'string' || text.length > 262144) return null;
  let model, provider;
  if (name === 'Codex') {
    // Only ordinary top-level literal settings; profile-specific or multiline configs need manual review.
    if (/'''|"""|^\s*profile\s*=/m.test(text)) return null;
    const root = text.split(/^\s*\[/m)[0];
    const literal = key => root.match(new RegExp('^' + key + '\\s*=\\s*["\']([\\w.:/@+-]+)["\']\\s*(?:#.*)?$', 'm'))?.[1];
    model = literal('model');
    provider = literal('model_provider') || 'openai';
  } else if (name === 'Hermes') {
    const simple = text.match(/^model:[ \t]*["']?([\w.:/@+-]+)["']?[ \t]*(?:#.*)?\r?$/m);
    if (simple) {
      model = simple[1];
    } else {
      const block = text.match(/^model:[ \t]*(?:#.*)?\r?\n((?:(?: +[^\n]*|[ \t]*|#[^\n]*)\r?\n| +[^\n]*$)+)/m)?.[1];
      const indent = block?.match(/^( +)[\w-]+:/m)?.[1];
      if (!indent) return null;
      const field = key => block.match(new RegExp('^' + indent + key + ':[ \\t]*["\']?([\\w.:/@+-]+)["\']?[ \\t]*(?:#.*)?\\r?$', 'm'))?.[1];
      model = field('default');
      provider = field('provider');
    }
    if (provider === 'auto') provider = null;
  } else {
    const data = jsonSettings(text);
    // OpenClaw's public config get command emits the model value itself.
    if (name === 'OpenClaw' && typeof data === 'string') model = data;
    else if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    switch (name) {
      case 'GitHub Copilot': model = data.model; provider = 'github-copilot'; break;
      case 'Claude Code': model = data.model; provider = 'anthropic'; break;
      case 'Letta Code': model = data.recentModels?.[0]; break;
      case 'OpenClaw': {
        const selection = data.agents?.defaults?.model ?? data;
        model = typeof selection === 'string' ? selection : selection?.primary;
        break;
      }
      case 'Pi': {
        const piModel = scalar(data.defaultModel);
        const piProvider = scalar(data.defaultProvider);
        if (!piModel || (data.defaultProvider !== undefined && !piProvider)) return null;
        return {model: piModel, provider: piProvider};
      }
      case 'Empryo': model = data.defaultModel; break;
      default: model = data.model;
    }
  }
  model = scalar(model);
  if (!model) return null;
  if (!provider && model.includes('/')) {
    const slash = model.indexOf('/');
    provider = model.slice(0, slash);
    model = model.slice(slash + 1);
  }
  return {model, provider: scalar(provider)};
}

export function matchingRoutes(preference, catalog) {
  if (!preference) return [];
  return catalog.flatMap(endpoint => (endpoint.catalog || []).filter(route =>
    route.hidden !== true && route.entitled !== false && route.compatible !== false &&
    (!route.operations?.length || route.operations.some(op => op === 'chat.stream' || op === 'chat.complete')) &&
    (!preference.provider || (route.provider_family_id || endpoint.family_id || endpoint.provider_family_id) === preference.provider) &&
    (route.provider_model_id || route.model_id) === preference.model
  ).map(route => ({endpoint: endpoint.endpoint_id, label: endpoint.endpoint_name,
    model: endpoint.shared ? route.model_id : route.provider_model_route_id || route.model_id})));
}
