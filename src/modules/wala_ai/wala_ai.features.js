// Feature-specific questions take precedence over generic booking and ride verbs.
export function featureIntent(message, previous = '') {
  previous = String(previous || '');
  const q = message.toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  const stay = /\b(hom[e]?ly\s*stays?|home\s*stays?|homley\s*stays?|stays?|my homestays|hotels?|rooms?|accommodation|lodging|guest requests?|guest bookings?|host (?:my|your|a) home|list my home|hosting|host dashboard|kamra|kamre|rehne ki jagah|room kavali)\b|कमरा|होमस्टे|హోమ్ స్టే|రూమ్/.test(q);
  const expense = /\b(expenses?|expeses|my spending|personal spending|spending report|expensess|expenes|expence|expences?|expnses?|expens|kharch[aey]?|karcha|khata|hisab|hisaab|kharchu|bill splitting|settle(?:ments?| up)?|who owes|owe me|i owe|splitwise|group bills?|split bills?|bill split|split the bill|split a bill|invite code|join code|join book|join a book|join an expense book|shared book|new book|add a bill|my books|personal book|create (?:a )?book|my balances?)\b|खर्च|हिसाब|ఖర్చ|లెక్క/.test(q) ||
    /\b(split|divide|share)\b.*\b(costs?|bills?|rent|money|amount|friends|people|equally|shares|percent|rupees)\b|\bsplit\s*(?:rs\.?|₹)?\s*\d/.test(q);
  const other = /\b(ride|rides|carpool|bikepool|parking|stranger|driver|wallet|sos|emergency)\b/.test(q);
  if (!other && !expense && /\b(check in|check out|checkin|checkout)\b/.test(q)) return 'STAY_TRIPS';
  if (!stay && !expense && !other && /\b(not showing|missing|where is it|cant see|cannot see)\b/.test(q)) {
    if (previous === 'STAY_REQUESTS' || previous === 'STAY_HOST') return 'STAY_REQUESTS';
    if (previous.startsWith('STAY_')) return 'STAY_TRIPS';
    if (previous.startsWith('EXPENSE_')) return 'EXPENSE_MISSING';
  }
  const stayFollow = previous.startsWith('STAY_') && !other && !expense &&
    /\b(cancel|refund|pay|payment|review|rate|hosting|host|list|status|pending|approval|requests?|guests?|past|upcoming|my trips|bookings?|book it|kyc|dates|price)\b/.test(q);
  const expenseFollow = previous.startsWith('EXPENSE_') && !other && !stay &&
    /\b(split|equally|unequal|shares|percent|percentage|exact|budget|insights|categories|invite|join|edit|delete|payment|paid|balances?|members|add one|personal|group|spending|settle|closed|reopen)\b/.test(q);
  if (other && !stay && !expense) return null;
  if (expense || expenseFollow) {
    if (/\b(not showing|missing|cannot see|closed|reopen)\b/.test(q)) return 'EXPENSE_MISSING';
    if (/\b(spending|spent)\b/.test(q)) return 'EXPENSE_SPENDING';
    if (/\b(undo|reverse|remove|delete)\b.*\b(payment|settlement)\b/.test(q)) return 'EXPENSE_UNDO';
    if (/\b(settle|settlement|settle up|repay|payment|paid back|record payment|record a payment)\b/.test(q)) return 'EXPENSE_SETTLE';
    if (/\b(owe|owes|balances?|due|dues|gets back|pending|hisaab|hisab)\b/.test(q)) return 'EXPENSE_BALANCE';
    if (/\b(join|invite|code|members?|invite friends)\b/.test(q)) return 'EXPENSE_JOIN';
    if (/\b(budget|limit|insights?|reports?|analytics|categories|monthly)\b/.test(q)) return 'EXPENSE_BUDGET';
    if (/\b(edit|delete|change|correct|remove)\b/.test(q)) return 'EXPENSE_EDIT';
    if (/\b(split|divide|equal|equally|unequal|shares|percent|percentage|exact|splitwise)\b/.test(q)) return 'EXPENSE_SPLIT';
    if (/\b(add|record|enter|paid|log)\b/.test(q)) return 'EXPENSE_ADD';
    if (/\b(new|create|start|personal|group|book)\b/.test(q)) return 'EXPENSE_BOOK';
    return 'EXPENSE_HELP';
  }
  if (!stay && !stayFollow) return null;
  if (/\b(cancel|cancellation|refund)\b/.test(q)) return 'STAY_CANCEL';
  if (/\b(review|reviews|rate|rating|past|feedback)\b/.test(q)) return 'STAY_REVIEW';
  if (/\b(pay|paying|payment|upi|cash|charge|charged|cost|price)\b/.test(q)) return 'STAY_PAY';
  if (/\b(guest requests?|requests|approve|decline|accept|reject|manage|dashboard|my listings|pending guests|upcoming guests)\b/.test(q)) return 'STAY_REQUESTS';
  if (/\b(hosting|host|list|publish|rent out|add|kyc|verification|become a host|host (?:a|my|your|home|room|stay))\b/.test(q)) return 'STAY_HOST';
  if (/\b(my|booked|status|pending|confirmed|upcoming|bookings|not showing|checkin|checkout|check in|check out)\b/.test(q)) return 'STAY_TRIPS';
  return 'STAY_FIND';
}

const guides = {
  STAY_FIND: ['Find a stay', '/homestay/find',
    'Choose a city or landmark, dates and guest count. Open a home to check the price and rules, then tap **Request to book**. Wait for the host to confirm before travelling.',
    ['Show my stays', 'How do I pay for a stay?', 'Host my home']],
  STAY_HOST: ['Open HomelyStay', '/homestay',
    'Open **Hosting** and choose the option to list your home. Complete the ID check if asked, then add the address, photos, amenities and nightly rate. Existing hosts can use the add-home icon on the Hosting screen.',
    ['Manage guest requests', 'How do guests pay for a stay?']],
  STAY_REQUESTS: ['Guest requests', '/homestay/hosting',
    'In **Requests**, open a guest booking to review the dates and party size before accepting or declining. Confirmed stays appear under **Upcoming**. Use **My stays** to manage listings.',
    ['Host my home', 'Show my stays']],
  STAY_TRIPS: ['My stays', '/homestay/trips',
    'Open **Upcoming** to check the booking status and dates. A pending request still needs host approval. Completed or cancelled stays are in **Past**.',
    ['Cancel a stay', 'Review a past stay', 'Find a stay']],
  STAY_CANCEL: ['My stays', '/homestay/trips',
    'Open **Upcoming**, select the booking and check whether **Cancel** is available. Review the details before confirming. If you are hosting, open the guest booking in Hosting. I have not cancelled anything.',
    ['Show my stays', 'Manage guest requests']],
  STAY_PAY: ['My stays', '/homestay/trips',
    'A request does not charge you. Once the host confirms, pay the host directly at check-in by cash or UPI. Check the booking total in **My stays**.',
    ['Show my stays', 'Cancel a stay']],
  STAY_REVIEW: ['Past stays', '/homestay/trips',
    'In **Past**, open a completed stay. If a review is due, choose a star rating, add your feedback and submit it.',
    ['Show my stays', 'Find a stay']],
  EXPENSE_MISSING: ['Open Expenses', '/expenses',
    'Check **Personal** for private entries and **Groups & trips** for shared ones. Open the right book and check **Activity**. If the book is closed, no new expenses can be added until it is reopened.',
    ['Join book with code', 'Add an expense', 'Show my expense balances']],
  EXPENSE_SPENDING: ['Open Expenses', '/expenses',
    'Open **My spending** to see your spending across books. For a single book, choose it and open **Insights**. To change a spending limit, use **Budget**.',
    ['Set an expense budget', 'Add an expense']],
  EXPENSE_HELP: ['Open Expenses', '/expenses',
    'Use **Personal** to track your own spending. For shared costs, open **Groups & trips** and create or join a book. Record each bill once, then check **Balances** to see who owes whom.',
    ['Create an expense book', 'Split a bill', 'Show my expense balances']],
  EXPENSE_BOOK: ['Open Expenses', '/expenses',
    'For private spending, open **Personal**. For a trip or flat, go to **Groups & trips**, tap **New book**, enter a name and tap **Create book**. Invite friends with the book code.',
    ['Join book with code', 'Add an expense', 'Set an expense budget']],
  EXPENSE_JOIN: ['Open Expenses', '/expenses',
    'To invite someone, open the shared book and share its **Invite code** privately. To join, choose **Join with code** in Expenses, enter the code there and select **Join book**. You do not need to send me the code.',
    ['Add an expense', 'Split a bill']],
  EXPENSE_ADD: ['Open Expenses', '/expenses',
    'Open the right book and tap **Add expense**. Enter the amount and category. For a shared bill, select who paid and who participated, check each share, then save.',
    ['Split a bill', 'Edit an expense', 'Show my expense balances']],
  EXPENSE_SPLIT: ['Open Expenses', '/expenses',
    'Open a shared book and tap **Add expense**. Choose the payer and participants. Select **Equal** for the same amount each, **Exact** for rupee amounts, **%** for percentages totalling 100, or **Shares** for weights such as 2:1. Check the amounts before saving.',
    ['Show my expense balances', 'Settle up', 'Join book with code']],
  EXPENSE_BALANCE: ['Open Expenses', '/expenses',
    'Open a shared book and tap **Balances** for the breakdown and suggested payments. A positive balance means you get money back. A negative balance means you owe money.',
    ['Settle up', 'Add an expense']],
  EXPENSE_SETTLE: ['Open Expenses', '/expenses',
    'In your shared book, open **Balances**, choose **Settle up** and check who pays whom. Record the payment only after it has actually happened. This chat does not move money.',
    ['Undo an expense payment', 'Show my expense balances']],
  EXPENSE_UNDO: ['Open Expenses', '/expenses',
    'In **Activity**, swipe left on the recorded payment and review the undo prompt. This changes the book only. It cannot reverse an external payment.',
    ['Show my expense balances', 'Settle up']],
  EXPENSE_BUDGET: ['Open Expenses', '/expenses',
    'Choose a book and open **Budget** to set a spending limit. Check **Insights** after adding expenses to see how your spending is distributed.',
    ['Add an expense', 'Split a bill']],
  EXPENSE_EDIT: ['Open Expenses', '/expenses',
    'Open the book, find the entry in **Activity** and open its details. Use the edit or delete option if available. Check the payer and shares before saving a correction.',
    ['Add an expense', 'Show my expense balances']],
};

export async function featureAnswer(intent, message, userId, services) {
  const guide = guides[intent];
  if (!guide) return null;
  const [label, route, instructions, suggestions] = guide;
  const actions = [{ label, route, primary: true }];
  if (intent === 'STAY_REVIEW') actions[0].routeExtra = 1;
  if (intent === 'STAY_CANCEL') actions.push({ label: 'Hosting', route: '/homestay/hosting' });
  let intro = '';
  if (intent === 'EXPENSE_SPLIT') {
    const match = message.replace(/,/g, '').match(/\bsplit\s*(?:₹|rs\.?|inr)?\s*(\d{1,8}(?:\.\d{1,2})?)\s+(?:among|between|by|for|across|into)\s+(\d{1,3})\b/i);
    if (match && +match[2] > 1 && +match[1] > 0 && !/unequal|exact|percent|shares|%/i.test(message)) {
      const total = Math.round(+match[1] * 100);
      const n = +match[2], base = Math.floor(total / n), extra = total % n;
      const money = p => '₹' + (p / 100).toFixed(2);
      intro = extra ? extra + ' pay ' + money(base + 1) + ' each and ' + (n - extra) + ' pay ' + money(base) + ' each.' : money(base) + ' each for ' + n + ' people.';
    }
  }
  if (['STAY_TRIPS', 'STAY_REQUESTS', 'EXPENSE_BALANCE'].includes(intent) && !/\bhow\b/i.test(message)) {
    try {
      if (intent === 'EXPENSE_BALANCE') {
        const groups = (await services.listGroups(userId)).filter(g => g.type !== 'SOLO' && !g.isArchived);
        let owe = 0, back = 0;
        for (const group of groups) {
          const balance = Math.round(group.myBalance * 100);
          if (!Number.isFinite(balance)) throw new Error('Missing balance');
          if (balance < 0) owe -= balance;
          else back += balance;
        }
        intro = groups.length ? 'Across ' + groups.length + ' open shared books, you owe ₹' + (owe / 100).toFixed(2) + ' and are owed ₹' + (back / 100).toFixed(2) + '.' : 'You have no open shared books yet.';
      } else {
        const { guest, host } = await services.getProfileSummary(userId);
        intro = intent === 'STAY_TRIPS'
          ? 'Upcoming stays (including pending requests): ' + guest.upcomingTrips + '. Reviews due: ' + guest.reviewsDue + '.'
          : 'Guest requests waiting: ' + host.pendingRequests + '. Upcoming guest bookings: ' + host.upcomingBookings + '.';
      }
    } catch {
      intro = 'I could not refresh your summary. Open the app screen below to check.';
    }
  }
  return { reply: intro ? intro + '\n\n' + instructions : instructions, actions, suggestions };
}
