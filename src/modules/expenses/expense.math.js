// Pure money math for expenses. All work is done in integer paise so totals
// always add up exactly; rupees only at the edges.

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);
export const toRupees = (paise) => Number((paise / 100).toFixed(2));

/**
 * Hand out `remainder` leftover paise one by one, largest fractional part first
 * (ties: the order given), so shares always sum to the total exactly.
 */
const distribute = (totalPaise, weights) => {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error('Split weights must add up to more than zero');
  const raw = weights.map((w) => (totalPaise * w) / sum);
  const base = raw.map(Math.floor);
  let remainder = totalPaise - base.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) base[order[k].i] += 1;
  return base;
};

/**
 * Work out what each participant owes for one expense.
 * @param {number} amount  total in rupees
 * @param {'EQUAL'|'EXACT'|'PERCENT'|'SHARES'} splitType
 * @param {{userId: string, value?: number}[]} participants
 *   EQUAL: value ignored. EXACT: rupees. PERCENT: 0-100. SHARES: units (e.g. 2 = double).
 * @returns {{userId: string, amount: number, value: number|null}[]}  amounts in rupees
 */
export const computeShares = (amount, splitType, participants) => {
  const total = toPaise(amount);
  if (!(total > 0)) throw new Error('Amount must be more than zero');
  const people = (participants || []).filter((p) => p && p.userId);
  if (people.length === 0) throw new Error('Pick at least one person to split with');
  const ids = new Set(people.map((p) => p.userId));
  if (ids.size !== people.length) throw new Error('A person is listed twice in the split');

  let paise;
  switch (splitType) {
    case 'EQUAL':
      paise = distribute(total, people.map(() => 1));
      break;
    case 'EXACT': {
      paise = people.map((p) => toPaise(p.value || 0));
      if (paise.some((x) => x < 0)) throw new Error('Amounts cannot be negative');
      const sum = paise.reduce((a, b) => a + b, 0);
      if (sum !== total) {
        throw new Error(`Exact amounts add up to ₹${toRupees(sum)}, but the expense is ₹${toRupees(total)}`);
      }
      break;
    }
    case 'PERCENT': {
      const pct = people.map((p) => Number(p.value || 0));
      if (pct.some((x) => x < 0)) throw new Error('Percentages cannot be negative');
      const sum = pct.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 100) > 0.01) throw new Error(`Percentages add up to ${Number(sum.toFixed(2))}%, they must make 100%`);
      paise = distribute(total, pct);
      break;
    }
    case 'SHARES': {
      const units = people.map((p) => Number(p.value || 0));
      if (units.some((x) => x < 0)) throw new Error('Shares cannot be negative');
      paise = distribute(total, units);
      break;
    }
    default:
      throw new Error('Unknown split type');
  }

  return people.map((p, i) => ({
    userId: p.userId,
    amount: toRupees(paise[i]),
    value: splitType === 'EQUAL' ? null : Number(p.value || 0),
  }));
};

/**
 * Net balance per user: + means the group owes them, - means they owe.
 * paid (+) - their shares (-) + settlements they paid (+) - settlements received (-).
 */
export const computeBalances = (memberIds, expenses, settlements) => {
  const bal = new Map(memberIds.map((id) => [id, 0]));
  const add = (id, paise) => bal.set(id, (bal.get(id) || 0) + paise);
  for (const e of expenses) {
    add(e.paidById, toPaise(e.amount));
    for (const s of e.shares) add(s.userId, -toPaise(s.amount));
  }
  for (const s of settlements) {
    add(s.fromUserId, toPaise(s.amount));
    add(s.toUserId, -toPaise(s.amount));
  }
  return bal; // Map<userId, paise>
};

/**
 * Fewest payments that clear everyone: repeatedly match the biggest debtor
 * with the biggest creditor. Returns [{fromUserId, toUserId, amount (rupees)}].
 */
export const simplifyDebts = (balances) => {
  const debtors = [];
  const creditors = [];
  for (const [id, p] of balances) {
    if (p < 0) debtors.push({ id, p: -p });
    else if (p > 0) creditors.push({ id, p });
  }
  const out = [];
  while (debtors.length && creditors.length) {
    debtors.sort((a, b) => b.p - a.p);
    creditors.sort((a, b) => b.p - a.p);
    const d = debtors[0];
    const c = creditors[0];
    const pay = Math.min(d.p, c.p);
    out.push({ fromUserId: d.id, toUserId: c.id, amount: toRupees(pay) });
    d.p -= pay;
    c.p -= pay;
    if (d.p === 0) debtors.shift();
    if (c.p === 0) creditors.shift();
  }
  return out;
};
