// The host supplies display values and handles every intent. This view has no OS access.
window.OpenClankSetup = function mountSetup(root, send) {
  const languages = window.setupLanguages || {};
  function matchLocale(tag) {
    const locale = new Intl.Locale(tag);
    if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-Hant' : 'zh-Hans';
    if (locale.language === 'es' && locale.region && !['ES', 'GQ'].includes(locale.region)) return 'es-419';
    return locale.language;
  }
  const locale = (navigator.languages || [navigator.language]).map(matchLocale)
    .find(id => id === 'en' || Object.hasOwn(languages, id)) || 'en';
  const messages = languages[locale] || {};
  const creditHeadings = {
    'ACKNOWLEDGMENTS.md':'Acknowledgments', 'licenses/BUNDLED-COMPONENTS.md':'Component notices',
    'LICENSE':'Open Clank license', 'licenses/REFERENCE-CREDITS.md':'Reference credits',
  };
  const noticeTitles = {...creditHeadings,
    'licenses/FONT-NOTICES.md':'Bundled font notices',
    'licenses/CODEMIRROR-LICENSES.md':'CodeMirror and Lezer notices',
    'static/js/copal/SPELLING-LICENSES.md':'Copal spelling assets',
    'licenses/FRONTEND-LICENSES.md':'Frontend and icon notices',
    'MiMo Code package and skill licenses.md':'MiMo Code package and skill licenses',
  };
  const t = source => Object.hasOwn(messages, source) ? messages[source] : source;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  document.title = t(document.title);
  const make = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = ['code', 'pre'].includes(tag) ? text : t(text);
    if (cls) el.className = cls;
    return el;
  };
  const bar = make('header', null, 'oc-bar');
  const mark = make('img');
  mark.src = '../SVG/open-clank-pyramid-eye.svg'; mark.alt = '';
  const platform = make('span', '', 'oc-platform');
  bar.append(mark, make('span','Open Clank Setup'), platform);
  const layout = make('div', null, 'oc-layout');
  const steps = make('ol',null,'oc-steps');
  steps.setAttribute('aria-label',t('Installation progress'));
  const rail = make('aside',null,'oc-rail');
  const eye = make('img',null,'oc-sidebar-eye');
  eye.alt = ''; eye.src = '../../../icons/open-clank-appimage-eye.png';
  rail.append(eye,steps);
  const body = make('section',null,'oc-content');
  const title = make('h1'); title.tabIndex = -1;
  const area = make('div');
  const status = make('p'); status.setAttribute('role','status');
  const progress = make('progress',null,'oc-progress');
  progress.max = 100; progress.setAttribute('aria-label',t('Install progress'));
  const actions = make('footer',null,'oc-actions');
  body.append(title,area,status,progress); layout.append(rail,body); root.replaceChildren(bar,layout,actions);
  let lastPhase;
  function button(label,type,primary=false) {
    const el = make('button',label,primary ? 'primary' : '');
    el.type = 'button'; el.dataset.intent = type; el.onclick = () => send({type}); actions.append(el);
  }
  function choice(label,id,checked,radio=false) {
    const el = make('label',null,'oc-choice'), input = make('input');
    input.type = radio ? 'radio' : 'checkbox';
    input.name = radio ? 'install-mode' : id; input.value = id; input.checked = checked;
    input.onchange = () => send({type:radio ? 'mode' : 'option',id,checked:input.checked});
    el.append(input,document.createTextNode(t(label))); area.append(el);
  }
  function render(s) {
    const oldFocus = root.contains(document.activeElement) ? document.activeElement : null;
    const changed = s.phase !== lastPhase;
    const copy = s.platform === 'mac', linux = s.platform === 'linux';
    platform.textContent = ({mac:'macOS',windows:'Windows',linux:'Linux · AppImage'})[s.platform];
    const stages = ['Welcome','Terms of use','Licenses & credits','Install'];
    const active = s.phase === 'welcome' ? 0 : s.phase === 'terms' ? 1 : s.phase === 'credits' ? 2 : 3;
    if (changed) {
      steps.replaceChildren(...stages.map((name,i) => {
        const item = make('li',name);
        if (i === active) item.setAttribute('aria-current','step');
        if (i < active || s.phase === 'complete') item.className = 'finished';
        return item;
      }));
    }
    // Keep the progress control and Cancel button mounted across progress updates.
    if (!changed && s.phase === 'working' && actions.childElementCount === Number(Boolean(s.canCancel))) {
      updateProgress(s); return;
    }
    lastPhase = s.phase;
    title.classList.toggle('oc-visually-hidden',s.phase === 'welcome');
    area.replaceChildren(); actions.replaceChildren(); status.textContent = ''; status.className = ''; progress.hidden = true;
    const paragraph = text => area.append(make('p',text));
    if (s.phase === 'welcome') {
      title.textContent = t('Set up Open Clank');
      const art = make('img',null,'oc-art'); art.alt = ''; art.src = '../SVG/open-clank-wordmark-wide.svg'; area.append(art);
      paragraph(linux ? 'Run from this AppImage or add Open Clank to your applications menu.' : 'Install the workspace for your chats, journal and projects.');
      if (linux) {
        choice('Add to my applications','integrated',s.mode === 'integrated',true);
        choice('Run this AppImage once','portable',s.mode === 'portable',true);
      }
      button('Close','close'); button('Continue','terms',true);
    } else if (s.phase === 'terms') {
      title.textContent = t('Terms of use');
      if (window.setupDocuments) {
        const parts = window.setupDocuments.terms.trim().split(/\n\s*\n/);
        for (const part of parts) paragraph(part);
        if (parts.some(part => t(part) !== part)) {
          const original = make('details');
          original.append(make('summary', 'Original terms (English)'));
          const text = make('div'); text.lang = 'en'; text.dir = 'ltr';
          text.textContent = window.setupDocuments.terms;
          original.append(text); area.append(original);
        }
      } else {
        const text = make('iframe',null,'oc-terms');
        text.src = 'terms.txt'; text.title = t('Terms of use'); area.append(text);
      }
      button('Back','back'); button('Accept & continue','credits',true);
    } else if (s.phase === 'credits') {
      title.textContent = t('Licenses & credits');
      paragraph('Thank you to the contributors behind Odysseus, Copal, MiMo Code, opencode, Lore and the tools, fonts and artwork that make Open Clank possible.');
      if (window.setupDocuments) {
        const {notices, markdown, labels} = window.setupDocuments;
        const labelFor = name => t(noticeTitles[name] || labels?.[name] || name);
        const names = Object.keys(notices).sort((a,b) => labelFor(a).localeCompare(labelFor(b), locale, {sensitivity:'base'}));
        const rows = new Map();
        function display(name) {
          const row = rows.get(name);
          if (row.childElementCount > 1) return;
          if (!markdown?.[name]) {
            const text = make('pre', notices[name]);
            text.lang = 'en'; text.dir = 'ltr';
            row.append(text);
            return;
          }
          const article = make('article', null, 'oc-notice');
          article.lang = 'en'; article.dir = 'ltr';
          // Generated at packaging time with raw HTML and image loading disabled.
          article.innerHTML = markdown[name];
          for (const link of article.querySelectorAll('a[href]')) {
            const url = new URL(link.getAttribute('href'), new URL(name, 'https://notices.invalid/'));
            if (s.externalNoticeLinks && url.origin !== 'https://notices.invalid' && ['http:', 'https:'].includes(url.protocol)) {
              link.href = url.href;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              continue;
            }
            link.onclick = event => {
              event.preventDefault();
              if (url.origin !== 'https://notices.invalid') {
                if (['http:', 'https:'].includes(url.protocol)) send({type:'notice-link', url:url.href});
                return;
              }
              const target = decodeURIComponent(url.pathname.slice(1));
              const next = rows.get(target);
              if (!next) return;
              display(target);
              next.open = true;
              const heading = [...next.querySelectorAll('h1,h2,h3,h4')].find(el =>
                el.textContent.toLowerCase().replace(/[^a-z0-9 -]/g,'').replace(/ +/g,'-') === url.hash.slice(1));
              (heading || next).scrollIntoView({block:'start'});
            };
          }
          row.append(article);
        }
        for (const name of names) {
          const row = make('details');
          row.append(make('summary',labelFor(name)));
          rows.set(name,row);
          row.ontoggle = () => { if (row.open) display(name); };
          area.append(row);
        }
        const acknowledgments = rows.get('ACKNOWLEDGMENTS.md');
        if (acknowledgments) {
          display('ACKNOWLEDGMENTS.md');
          acknowledgments.open = true;
        }
      } else {
        for (const name of Object.keys(creditHeadings).sort((a,b) => t(creditHeadings[a]).localeCompare(t(creditHeadings[b]), locale))) {
          const link = make('a',creditHeadings[name]);
          link.href = '../../../../' + (name === 'LICENSE' ? '../LICENSE' : name);
          link.target = '_blank'; link.rel = 'noopener noreferrer'; area.append(link);
        }
      }
      button('Back','back'); button('Continue','review',true);
    } else if (s.phase === 'review') {
      if (linux && s.mode === 'portable') {
        title.textContent = t('Run Open Clank once');
        paragraph('Open Clank will run from this AppImage without adding an applications menu entry.');
        button('Back','back'); button('Run once','portable',true);
      } else {
      title.textContent = t(s.existing ? 'Review update' : 'Review installation');
      paragraph(s.existing ? 'An installation already exists at this destination. Choose Update to replace its application files.' : copy ? 'Setup will copy Open Clank to Applications for you.' : 'Open Clank will be available from this location.');
      area.append(make('code',s.destination,'oc-path'));
      if (copy) paragraph('Setup updates older setting names in your saved launch profile and its configuration file.');
      if (linux) paragraph('Adds a launcher under Education in your applications menu.');
      for (const option of s.options || []) choice(option.label,option.id,option.checked);
      button('Back','back');
      button(s.existing ? 'Update Open Clank' : copy ? 'Copy to Applications' : 'Install Open Clank','install',true);
      }
    } else if (s.phase === 'working') {
      title.textContent = t('Setting up Open Clank'); updateProgress(s);
      if (s.canCancel) button('Cancel','cancel');
    } else if (s.phase === 'error') {
      title.textContent = t('Setup needs attention'); status.className = 'error'; status.textContent = t(s.message);
      if (s.details) { const d = make('details'); d.append(make('summary','Technical details'),make('code',s.details,'oc-path')); area.append(d); }
      button('Close','close'); if (s.canRetry) button('Try again','retry',true);
    } else if (s.phase === 'cancelled') {
      title.textContent = t('Setup cancelled'); paragraph(s.message); button('Close','close'); button('Review setup','review',true);
    } else if (s.phase === 'complete') {
      title.textContent = t('Open Clank is ready'); paragraph(s.message); area.append(make('code',s.destination,'oc-path'));
      if (s.canLaunch === false) button('Finish','close',true);
      else { button('Done','close'); button('Open Clank','launch',true); }
    } else if (s.phase === 'closed') {
      title.textContent = t(s.message || 'Setup closed');
    }
    if (changed && oldFocus) title.focus({preventScroll:true});
    else if (oldFocus?.matches('input')) [...area.querySelectorAll('input')].find(input=>input.value===oldFocus.value)?.focus();
  }
  function updateProgress(s) {
    progress.hidden = false;
    if (Number.isFinite(s.percent)) progress.value = Math.max(0,Math.min(100,s.percent));
    else progress.removeAttribute('value');
    if (status.textContent !== t(s.message)) status.textContent = t(s.message);
  }
  return {render,t};
};
