export function createClankshopHelp(el) {
  return el('details', {class:'cs-help'},
    el('summary', {text:'Clankshop help'}),
    el('p', {text:'Open a worker’s chat to review its work. Partial totals omit missing history.'}),
    el('p', {text:'Human tracking starts off. Pause to keep counts or clear them to keep only tool history and earned upgrades.'}),
    el('p', {text:'One completed call or 20 tracked actions earns one credit. Boost only adds game points.'}),
    el('p', {text:'Steer with ← ↑ →. Press ↓ for Auto. Adjust timing if the beat sounds late or early.'}),
    el('p', {text:'Preview is separate. Choose reduced motion in View settings. Audio starts muted.'}));
}
