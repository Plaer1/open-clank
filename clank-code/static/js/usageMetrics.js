import {usageLabel,el,btn,panel,metrics,fmt,number,timeChart,ranking,dataTable,identityColor} from './usageCharts.js';
function currencyTotals(values,state){return Object.entries(values||{}).map(([currency,value])=>fmt({value,currency,state},{money:true})).join(' · ')||'—';}
export function renderMetrics(root,data={},options={}){
 const view=el('div','','usage-metrics-page usage-analytical-page');const totals=data.summary?.totals||{};const cost=options.mode==='cost';const buckets=data.buckets?.buckets||[];const groups=data.groups?.groups||[];const tokenValue=options.metric==='tokens'?{value:number(totals.input_tokens)!=null||number(totals.output_tokens)!=null?(number(totals.input_tokens)??0)+(number(totals.output_tokens)??0):null,state:totals.input_tokens?.state===totals.output_tokens?.state?totals.input_tokens?.state:'partial'}:totals[options.metric];const days=buckets.filter(b=>number(b.value)>0).length;const max=buckets.reduce((best,b)=>number(b.value)>number(best?.value)?b:best,null);const scopeDays=options.scope?.start?Math.max(1,Math.ceil((Date.parse(options.scope.end)-Date.parse(options.scope.start))/86400000)):null;
 const weighted = data.cache?.coverage?.truncated ? null : data.cache?.cache_rate?.weighted_input;
 const cards=[ [cost?'Estimated cost':options.metric==='tokens'?'Tokens (input + output)':options.metric?.replaceAll('_',' ')||'Tokens',cost?currencyTotals(data.cost?.totals?.estimated,'estimated'):fmt(tokenValue)],['Input',fmt(totals.input_tokens)],['Output',fmt(totals.output_tokens)],['Cache read',fmt(totals.cache_read_tokens)],['Cache write',fmt(totals.cache_write_tokens)],['Reasoning',fmt(totals.reasoning_tokens)],['Daily burn',scopeDays&&!cost?fmt({value:number(tokenValue)!=null?number(tokenValue)/scopeDays:null,state:tokenValue?.state}):'—','average / display day'],['Peak day',fmt(max?.value,{money:cost}),(max?.local_start||max?.start)?.slice(0,10)],['Cache hit',fmt(weighted,{percent:true}),'Read ÷ (fresh input + read + write)'],['Active days',String(days)]];view.append(metrics(cards));if(cost)view.append(metrics([['Billed cost',currencyTotals(data.cost?.totals?.billed,'reported')],[usageLabel('unpriced','Unpriced components'),fmt(data.cost?.coverage?.unpriced),usageLabel('excluded','Excluded from the estimate')]]));
 if (cost) renderPriceCoverage(view, data.cost);
 const switches=(items,current,callback)=>{const row=el('div','','usage-segments');items.forEach(([value,label])=>{const b=btn(label,()=>callback?.(value));b.setAttribute('aria-pressed',String(value===current));row.append(b);});return row;};const groupItems=[['workspace_id','Workspace'],['actual_model','Model'],['provider_id','Provider']];
 const chart=panel(cost?'Cost over time':'Tokens over time',[switches([['area','Area'],['lines','Lines'],['bars','Bars']],options.chartStyle||'area',options.onChartStyle),switches(groupItems,options.group,options.onGroup)]);chart.append(timeChart({buckets,series:data.buckets?.series,style:options.chartStyle||'area',excluded:options.excluded,onExclude:options.onExclude,onDay:options.onDay,money:cost}));if(data.buckets?.error)chart.append(el('p',data.buckets.error,'usage-coverage'));view.append(chart);
 const attr=panel(cost?'Cost attribution':'Token attribution',[switches(groupItems,options.group,options.onGroup),switches([['treemap','Treemap'],['list','List']],options.attribution||'treemap',options.onAttribution)]);attr.append(el('small','Click a group to hide its chart series. Totals retain the selected scope.','usage-coverage'));const layout=el('div','','usage-attribution');const map=el('div','','usage-treemap');const list=el('ol','','usage-attribution-list');const good=groups.filter(g=>number(g.value)!=null&&number(g.value)>0);const visibleTotal=good.filter(g=>!options.excluded?.has(g.identity?.handle||g.key||g.kind)).reduce((sum,g)=>sum+number(g.value),0);groups.forEach((g,i)=>{const key=g.identity?.handle||g.key||g.kind;const excluded=options.excluded?.has(key);const label=g.identity?.label||g.label||g.key||'Unknown';if(!excluded&&number(g.value)>0){const tile=btn('',()=>options.onExclude?.(key),'usage-treemap-tile');tile.style.setProperty('--series-color',identityColor(key));tile.style.flex=number(g.value)+' 1 0px';tile.title=label+' · '+fmt(g.value,{money:cost});tile.setAttribute('aria-label',tile.title+' · hide group');if(number(g.value)/visibleTotal>=.05)tile.append(el('span',label+'\n'+fmt(g.value,{money:cost}),'usage-treemap-label'));map.append(tile);}const row=el('li');const toggle=btn(label,()=>options.onExclude?.(key));toggle.setAttribute('aria-pressed',String(!excluded));toggle.style.setProperty('--series-color',identityColor(key));row.append(toggle,el('strong',fmt(g.value,{money:cost})));list.append(row);});if((options.attribution||'treemap')==='treemap')layout.append(map);layout.append(list);attr.append(layout);if(!groups.length)attr.append(el('p',data.groups?.error||'No observed attribution for this scope.','usage-empty'));if(options.excluded?.size)attr.append(btn('Restore hidden groups',options.onRestore));view.append(attr);
 const pair=el('div','','usage-paired');const top=panel('Top Sessions');top.append(ranking(data.sessions?.sessions||[],{value:cost?'cost':'tokens',onOpen:options.onOpen,money:cost}));const cache=panel('Cache efficiency');cache.append(metrics([['Cache hit',fmt(weighted,{percent:true}),'Read ÷ (fresh input + read + write)'],['Cache reads',fmt(totals.cache_read_tokens)],['Cache writes',fmt(totals.cache_write_tokens)]]));cache.append(el('small',data.cache?.state||data.cache?.coverage?.state||'Not observed','usage-coverage'));const evidence=el('details','','usage-data-details');evidence.append(el('summary','Savings, pricing and coverage'),el('pre',JSON.stringify(data.cache||{},null,2)));cache.append(evidence);pair.append(top,cache);view.append(pair);
 const compare=panel('Compare groups');const form=el('div','','usage-comparison-controls');const dimension=el('select');dimension.setAttribute('aria-label','Comparison dimension');for(const [value,label]of [['actual_model','Model'],['workspace_id','Workspace']])dimension.append(Object.assign(el('option',label),{value}));const normalization=el('select');normalization.setAttribute('aria-label','Comparison normalization');for(const[value,label]of [['total','Total'],['per_session','Per session']])normalization.append(Object.assign(el('option',label),{value}));const left=el('select');left.setAttribute('aria-label','Left comparison group');const right=el('select');right.setAttribute('aria-label','Right comparison group');const fill=()=>{for(const select of [left,right]){select.replaceChildren();for(const choice of data.sessions?.choices?.[dimension.value]||[])select.append(Object.assign(el('option',choice.label),{value:choice.handle}));}if(right.options.length>1)right.selectedIndex=1;};dimension.addEventListener('change',fill);fill();const result=el('div','Choose two observed groups.','usage-comparison-result');result.setAttribute('role','status');const run=btn('Compare',async()=>{if(!left.value||!right.value||left.value===right.value){result.textContent='Choose two different groups.';return;}run.disabled=true;result.textContent='Comparing…';try{const answer=await options.onCompare?.({dimension:dimension.value,handles:[left.value,right.value],metric:cost?'cost':'tokens',normalization:normalization.value});if(!result.isConnected)return;const c=answer?.comparison||{};result.textContent=c.state==='unavailable'?`Unavailable · ${c.reason||'No comparable coverage'}`:`${c.state||'unknown'} · right − left ${c.delta??'—'} ${c.currency||c.unit||''}${normalization.value==='per_session'?' / session':''}`;result.append(dataTable(['Group','Tokens','Sessions','Cost'],(answer?.groups||answer?.sides||[answer?.left,answer?.right].filter(Boolean)).map(g=>[g.label,fmt(g.tokens),fmt(g.sessions),fmt(g.cost,{money:true})])));}catch(error){if(result.isConnected)result.textContent=error.message;}finally{run.disabled=false;}});form.append(dimension,left,right,normalization,run);compare.append(form,result);view.append(compare);
 const prior=panel('Previous equal period');prior.append(dataTable(['Measure','Current','Previous'],Object.keys(totals).map(k=>[k.replaceAll('_',' '),fmt(totals[k]),fmt(data.prior?.summary?.totals?.[k])])));prior.append(el('small',options.scope?.start?'Same duration, selected timezone.':'Choose a bounded range for comparison.','usage-coverage'));view.append(prior);
 const source=el('details','','usage-data-details');source.append(el('summary','Admitted pricing schedules and exact components'),el('pre'));source.addEventListener('toggle', () => {
   source.lastChild.textContent = source.open ? JSON.stringify(data.cost, null, 2) : '';
 });
 view.append(source);root.replaceChildren(view);
}

function renderPriceCoverage(view, report) {
  if (report?.error) {
    view.append(el('p', report.error, 'usage-error'));
    return;
  }
  if (!report) return;
  const row = el('div', '', 'usage-price-note');
  const rates = report.provenance?.equivalent;
  if (rates) {
    row.append(el('span', usageLabel('basis','Standard API equivalent · {date}. Includes subscription usage and assumes short cache writes. These rates apply when historical rates are missing.',{date:rates.date})));
    for (const url of rates.sources) {
      const link = el('a', url.includes('openai.com') ? 'OpenAI' : 'Anthropic');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(link);
    }
  }
  const reasons = new Map();
  for (const item of report.components || []) {
    if (item.state !== 'unpriced' || !item.reason) continue;
    reasons.set(item.reason, (reasons.get(item.reason) || 0) + 1);
  }
  if (reasons.size) {
    const details = el('details');
    details.append(el('summary', usageLabel('why','Why some costs are missing')));
    for (const [reason,count] of reasons) {
      const label = {missing_inclusion_profile:usageLabel('accounting','Token accounting unknown'),
        no_exact_effective_schedule:usageLabel('rate','No matching rate'),
        unsupported_or_missing_category:usageLabel('measurements','Missing measurements'),
        missing_required_subset:usageLabel('subset','Missing included token counts')}[reason] || usageLabel('incomplete','Incomplete token data');
      details.append(el('div', label + ' · ' + count));
    }
    row.append(details);
  }
  row.append(btn(usageLabel('export','Export cost report'), () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)], {type:'application/json'}));
    const a = el('a');
    a.href = url;
    a.download = 'open-clank-costs.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  view.append(row);
}
