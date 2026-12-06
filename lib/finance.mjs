import {
  AccessError,
  integer,
  priv,
  uid,
  now,
  audit,
  qty,
} from "./warehouse.mjs";
import {cashBalance,cashDelta,documentCash} from './cash-balance.mjs';
export {cashBalance} from './cash-balance.mjs';

const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow",
});
export const businessDate = (value = new Date()) =>
  dateFormat.format(new Date(value));
const validShop = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 2;
function checkShop(user, shop) {
  if (!validShop(shop)) throw Error("Выберите магазин");
  if (!priv(user) && (!["manager","cashier"].includes(user.role) || user.shop !== shop))
    throw new AccessError("Касса доступна только для вашего магазина");
}
function costBreakdown(line) {
  const parts =
    line.lots ||
    (line.costs &&
      Object.values(line.costs).map((buy) => ({ quantity: 1, buy })));
  if (!parts)
    return {
      known: line.cost ?? 0,
      unknown: line.cost == null ? line.quantity : 0,
    };
  return parts.reduce(
    (total, part) => {
      if (part.buy == null) total.unknown += part.quantity;
      else total.known += part.quantity * part.buy;
      return total;
    },
    { known: 0, unknown: 0 },
  );
}
export function cashChange(state, body, user) {
  checkShop(user, body.shop);
  if(user.role==='cashier' && body.type!=='deposit')throw new AccessError('Кассир может только вносить деньги в свою кассу');
  if (
    !["opening", "deposit", "withdrawal", "expense", "transfer", "repair_payment"].includes(
      body.type,
    )
  )
    throw Error("Выберите тип кассовой операции");
  if (body.type === "opening" && !priv(user))
    throw new AccessError(
      "Начальный остаток задаёт администратор или руководитель",
    );
  if (body.type === "repair_payment" && !priv(user))
    throw new AccessError("Затраты ремонта оплачивает руководитель");
  if (body.type !== "repair_payment" && Object.hasOwn(body, "repair"))
    throw Error("Ссылка на ремонт допустима только для выплаты его затрат");
  const amount = integer(
    body.amount,
    "Укажите положительную сумму в копейках",
    1,
  );
  const reason = String(body.reason || "").trim();
  if (!reason || reason.length > 500)
    throw Error("Укажите назначение операции, до 500 символов");
  if (body.type === "repair_payment") {
    const job = typeof body.repair === "string" && state.repairs?.find(item => item.id === body.repair);
    if (!job || job.status !== "delivered")
      throw Error("Выберите выданный ремонт с зафиксированной себестоимостью");
    if (job.shop !== body.shop)
      throw Error("Выплата выполняется из кассы точки ремонта");
    const direct = job.externalCost + job.laborCost;
    const paid = state.cash.filter(entry => entry.type === "repair_payment" && entry.repair === job.id)
      .reduce((total, entry) => total + entry.amount, 0);
    if (!Number.isSafeInteger(direct) || !Number.isSafeInteger(paid) || amount > direct - paid)
      throw Error("Сумма превышает неоплаченные прямые затраты ремонта");
  }
  if (
    body.type === "opening" &&
    state.cash.some(
      (item) => item.type === "opening" && item.shop === body.shop,
    )
  )
    throw Error("Начальный остаток для магазина уже задан");
  if (
    body.type === "transfer" &&
    (!validShop(body.to) || body.to === body.shop)
  )
    throw Error("Выберите другую кассу получателя");
  if (
    ["transfer", "withdrawal", "expense", "repair_payment"].includes(body.type) &&
    amount > cashBalance(state, body.shop)
  )
    throw Error("Недостаточно наличных в кассе");
  // Both sides of a transfer are one immutable row, saved with the HTTP
  // idempotency key in the same SQLite transaction.
  const entry = {
    id: uid(),
    at: now(),
    actor: user.name,
    actor_id: user.id,
    shop: body.shop,
    type: body.type,
    amount,
    reason,
  };
  if (body.type === "transfer") entry.to = body.to;
  // The delivered repair already charged these costs to profit. This row only
  // settles the cash payment, so it must never become another operating expense.
  if (body.type === "repair_payment") entry.repair = body.repair;
  state.cash.push(entry);
  audit(state, user, "Кассовая операция: " + reason, {
    shop: body.shop,
    to: entry.to,
  });
  return entry.id;
}

export function finance(state, user, options = {}) {
  if (!priv(user) && !["manager","cashier"].includes(user.role))
    throw new AccessError("Доступ запрещён");
  let shop = options.shop;
  if (shop !== undefined) checkShop(user, shop);
  else if (!priv(user)) {
    checkShop(user, user.shop);
    shop = user.shop;
  }
  const date = options.date || null;
  const from = options.from || date || null, to = options.to || date || null;
  for(const value of [from,to])if(value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value))throw Error('Укажите корректные границы периода');
  if(from && to && from>to)throw Error('Начало периода позже окончания');
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)
  )
    throw Error("Укажите корректную дату");
  const eventDate = (value) => {
    try {
      return businessDate(value);
    } catch {
      return "";
    }
  };
  const inPeriod = (value) => {const day=eventDate(value);return Boolean(day) && (!from || day>=from) && (!to || day<=to);};
  const documents = new Map(
    state.documents.map((document) => [document.id, document]),
  );
  const productMap=new Map(state.products.map(product=>[product.id,product]));
  const shops = state.shops.flatMap((name, index) => {
    if (shop !== undefined && index !== shop) return [];
    let revenue = 0,
      refunds = 0,
      knownCost = 0,
      unknownCostUnits = 0,
      writeoffCost = 0,
      unknownWriteoffUnits = 0,
      cashSales = 0,
      cardSales = 0,
      salesCount = 0,
      returnsCount = 0,
      soldUnits = 0,
      serviceSoldUnits = 0,
      serviceReturnedUnits = 0,
      serviceRevenue = 0,
      serviceRefunds = 0,
      hasUnknownSaleCost = false,
      cashOpening = 0,
      cashMovement = 0,
      cash = 0;
    const cashEvent = (amount, at) => {
      cash += amount;
      if (inPeriod(at)) cashMovement += amount;
      if (from && eventDate(at) && eventDate(at) < from) cashOpening += amount;
    };
    for (const document of state.documents.filter(
      (item) => item.shop === index && item.status === "posted",
    )) {
      const at = document.posted || document.created;
      const cashAmount = documentCash(document, documents);
      cashEvent(cashAmount, at);
      if (
        !inPeriod(at) ||
        !["sale", "customer_return", "writeoff"].includes(document.type)
      )
        continue;
      const sign = document.type === "customer_return" ? -1 : 1;
      if (document.type === "sale") salesCount++;
      if (document.type === "customer_return") returnsCount++;
      for (const line of document.lines) {
        const amount = line.quantity * line.sell,
          cost = costBreakdown(line);
        if (document.type === "writeoff") {
          writeoffCost += cost.known;
          unknownWriteoffUnits += cost.unknown;
          continue;
        }
        if (sign > 0) {
          revenue += amount;
          soldUnits += line.quantity;
        } else refunds += amount;
        if(productMap.get(line.product)?.kind==='service') {
          if(sign>0){serviceSoldUnits+=line.quantity;serviceRevenue+=amount;}
          else{serviceReturnedUnits+=line.quantity;serviceRefunds+=amount;}
        }
        const sale =
          document.type === "sale" ? document : documents.get(document.sale);
        if ((sale?.payment || "cash") === "cash") cashSales += sign * amount;
        else cardSales += sign * amount;
        knownCost += sign * cost.known;
        unknownCostUnits += sign * cost.unknown;
        // Signed unknown quantities can cancel between unrelated sales and
        // returns. They do not establish the missing purchase prices.
        if(cost.unknown>0)hasUnknownSaleCost=true;
      }
    }
    const entries = state.cash.filter(
      (entry) =>
        entry.shop === index ||
        (entry.type === "transfer" && entry.to === index),
    );
    for (const entry of entries) cashEvent(cashDelta(entry, index), entry.at);
    const expenses = entries
      .filter((entry) => entry.type === "expense" && inPeriod(entry.at))
      .reduce((n, entry) => n + entry.amount, 0);
    const netRevenue = revenue - refunds;
    const grossProfit=hasUnknownSaleCost?null:netRevenue-knownCost;
    const result = {
      shop: index,
      name,
      revenue,
      refunds,
      netRevenue,
      expenses,
      cash,
      cashOpening,
      cashMovement,
      cashClosing: cashOpening + cashMovement,
      cashSales,
      cardSales,
      salesCount,
      returnsCount,
      soldUnits,
      serviceSoldUnits,
      serviceReturnedUnits,
      netServiceUnits: serviceSoldUnits-serviceReturnedUnits,
      serviceRevenue,
      serviceRefunds,
      netServiceRevenue: serviceRevenue-serviceRefunds,
      inventoryUnits: state.products.filter((p) => p.kind !== "service").reduce(
        (n, p) => n + qty(state, p.id, index),
        0,
      ),
    };
    if (priv(user))
      Object.assign(result, {
        knownCost,
        unknownCostUnits,
        writeoffCost,
        unknownWriteoffUnits,
        grossProfit,
        grossMarginPercent: grossProfit!==null && netRevenue>0 ? grossProfit/netRevenue*100 : null,
        profit:
          hasUnknownSaleCost || unknownWriteoffUnits
            ? null
            : netRevenue - knownCost - expenses - writeoffCost,
      });
    return [result];
  });
  const entries = state.cash
    .filter(
      (entry) =>
        (priv(user) || entry.type !== "repair_payment") &&
        (shop === undefined ||
          entry.shop === shop ||
          (entry.type === "transfer" && entry.to === shop)) &&
        inPeriod(entry.at),
    )
    .slice()
    .reverse();
  const popular=new Map();
  for(const d of state.documents) {
    if(d.status!=='posted' || !['sale','customer_return'].includes(d.type) || (shop!==undefined && d.shop!==shop) || !inPeriod(d.posted||d.created))continue;
    for(const l of d.lines) {
      const p=productMap.get(l.product),row=popular.get(l.product)||{product:l.product,name:l.name||p?.name||'',kind:p?.kind||'other',quantity:0,revenue:0,refunds:0,netRevenue:0};
      const amount=l.quantity*l.sell;
      if(d.type==='sale'){row.quantity+=l.quantity;row.revenue+=amount;}else{row.quantity-=l.quantity;row.refunds+=amount;}
      row.netRevenue=row.revenue-row.refunds;popular.set(l.product,row);
    }
  }
  const topProducts=[...popular.values()].sort((a,b)=>b.netRevenue-a.netRevenue).slice(0,20);
  return { date, from, to, timeZone: "Europe/Moscow", shops, entries, topProducts };
}
