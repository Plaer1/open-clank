import { uiMessage as t } from '../util/uiMessage.js';

function loadStyles() {
  if (document.querySelector('link[data-topic-styles]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./topics.css', import.meta.url).href;
  link.dataset.topicStyles = '';
  document.head.append(link);
}

export function createTreeHouseFeature({ h, api }) {
  loadStyles();
  let epoch = 0;
  let achievementPanel;

  async function populate(body, path, fill) {
    const owner = epoch;
    const panel = h('section', { class:'oc-topics', 'aria-busy':'true' });
    body.replaceChildren(panel);
    try {
      const data = await api(path);
      if (owner === epoch && body.contains(panel)) fill(panel, data);
    } catch (error) {
      if (owner === epoch && body.contains(panel)) {
        panel.replaceChildren(h('p', { role:'alert', text:error.message }),
          h('button', { class:'copal-btn', text:t('Retry'), onclick:() => populate(body, path, fill) }));
      }
    } finally {
      panel.removeAttribute('aria-busy');
    }
  }

  function fillTopics(panel, { categories, aliases }) {
    const params = new URLSearchParams(location.search);
    const legacy = params.get('topic') || params.get('lesson') || params.get('activityId') ||
      params.get('course') || params.get('courseId') || new URLSearchParams(location.hash.slice(1)).get('treehouse-unit');
    const target = aliases[legacy] || legacy;
    const filter = h('select', { 'aria-label':t('All topics') }, h('option', { value:'', text:t('All topics') }));
    const search = h('input', { type:'search', placeholder:t('Search topics'), 'aria-label':t('Search topics') });
    const list = h('div', { class:'oc-topic-list' });
    const index = new Map();
    for (const category of categories) {
      filter.append(h('option', { value:category.id, text:t(category.title) }));
      for (const group of category.groups) {
        for (const topic of group.topics) index.set(topic.id, { topic, group, category });
      }
    }

    function jump(id) {
      const category = index.get(id)?.category || categories.find(c => c.id === id || c.groups.some(g => g.id === id));
      if (!category) return;
      search.value = '';
      filter.value = category.id;
      draw();
      const match = [...list.querySelectorAll('[data-topic]')].find(el => el.dataset.topic === id);
      if (!match) return;
      match.focus({ preventScroll:true });
      match.scrollIntoView({ block:'nearest' });
    }

    function row(topic) {
      const summary = h('summary', { text:t(topic.title), 'data-topic':topic.id });
      const related = topic.related.map(id => index.get(id)).filter(Boolean);
      if (!related.length) return h('li', { text:t(topic.title), tabindex:'-1', 'data-topic':topic.id });
      const details = h('details', {}, summary);
      details.ontoggle = () => {
        if (!details.open || details.childElementCount > 1) return;
        const links = h('div', { class:'oc-related', role:'group', 'aria-label':t('Related topics') });
        for (const item of related) links.append(h('button', {
          type:'button', text:t(item.topic.title), title:t(item.group.title), onclick:() => jump(item.topic.id),
        }));
        details.append(links);
      };
      return h('li', {}, details);
    }

    function draw() {
      const query = search.value.trim().toLocaleLowerCase();
      const content = document.createDocumentFragment();
      for (const category of categories) {
        if (filter.value && filter.value !== category.id) continue;
        const groups = h('div', { class:'oc-topic-groups' });
        for (const group of category.groups) {
          const items = group.topics.filter(topic =>
            [category, group, topic].some(entry => t(entry.title).toLocaleLowerCase().includes(query)));
          if (!items.length) continue;
          groups.append(h('section', {}, h('h3', { text:t(group.title), tabindex:'-1', 'data-topic':group.id }),
            h('ul', {}, items.map(row))));
        }
        if (groups.childElementCount) content.append(h('h2', { text:t(category.title), tabindex:'-1', 'data-topic':category.id }), groups);
      }
      list.replaceChildren(content.childElementCount ? content : h('p', { role:'status', text:t('No matching topics') }));
      list.scrollTop = 0;
    }
    search.oninput = filter.onchange = draw;
    panel.append(h('div', { class:'oc-topic-toolbar' }, search, filter), list);
    if (index.has(target) || categories.some(c => c.id === target || c.groups.some(g => g.id === target))) jump(target);
    else draw();
  }

  function renderAchievementsPanel(body) {
    achievementPanel = body;
    return populate(body, '/treehouse/achievements', (panel, data) => {
      const items = h('ul', { class:'oc-topic-list oc-milestones' });
      for (const entry of data.entries) {
        const state = entry.earned ? t('Earned') : t('Locked');
        items.append(h('li', { 'data-earned':String(entry.earned) },
          h('span', { 'aria-hidden':'true', text:entry.earned ? '✓' : '○' }),
          h('div', {}, h('strong', { text:t(entry.title) }), h('p', { text:t(entry.summary) })),
          h('span', { text:entry.earnedAt ? new Date(entry.earnedAt).toLocaleDateString() : state, 'aria-label':state })));
      }
      panel.append(h('h2', { text:t('Achievements') + ' · ' + data.counter }), items);
    });
  }

  function refreshAchievements() {
    if (achievementPanel?.isConnected && achievementPanel.getClientRects().length) void renderAchievementsPanel(achievementPanel);
  }
  document.addEventListener('openclank:achievement-unlocked', refreshAchievements);
  document.addEventListener('openclank:achievements-reset', refreshAchievements);

  function suspendScope() {
    epoch++;
    achievementPanel = null;
  }
  return { render:body => populate(body, '/treehouse', fillTopics), renderAchievementsPanel, suspendScope };
}
