// Pure cash arithmetic shared by stock posting and financial reports. Keeping it
// free of policy/domain imports avoids a warehouse <-> finance import cycle.
export const cashDelta = (entry, shop) =>
  entry.type === 'transfer'
    ? entry.amount * (entry.to === shop ? 1 : entry.shop === shop ? -1 : 0)
    : entry.shop !== shop
      ? 0
      : ['opening','deposit'].includes(entry.type)
        ? entry.amount
        : -entry.amount;

export function documentCash(document, documents) {
  if (!['sale','customer_return'].includes(document.type)) return 0;
  const sale = document.type === 'sale' ? document : documents.get(document.sale);
  if ((sale?.payment || 'cash') !== 'cash') return 0;
  return document.lines.reduce((total,line)=>total+line.quantity*line.sell,0) *
    (document.type === 'sale' ? 1 : -1);
}

export function cashBalance(state, shop) {
  const documents = new Map(state.documents.map(document=>[document.id,document]));
  return state.documents.filter(document=>document.shop===shop&&document.status==='posted')
    .reduce((total,document)=>total+documentCash(document,documents),0) +
    state.cash.reduce((total,entry)=>total+cashDelta(entry,shop),0);
}
