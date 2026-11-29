/**
 * Multilingual NLU & Fuzzy Normalization Engine for Wala AI.
 * Supports English, Hindi, Hinglish, Telugu, Telugu-English, shorthand, and typos.
 */

const TYPO_MAP = {
  bok: 'book',
  bokng: 'booking',
  boking: 'booking',
  bookng: 'booking',
  riide: 'ride',
  ryd: 'ride',
  ryde: 'ride',
  parkng: 'parking',
  prking: 'parking',
  parkin: 'parking',
  cheep: 'cheap',
  chep: 'cheap',
  tomorow: 'tomorrow',
  tommorow: 'tomorrow',
  tmrw: 'tomorrow',
  todai: 'today',
  frnd: 'friend',
  frnds: 'friends',
  frends: 'friends',
  cncl: 'cancel',
  cancle: 'cancel',
  stat: 'status',
  chupinchu: 'show',
  chupinchandi: 'show',
  dikhao: 'show',
  batao: 'show',
  kavali: 'need',
  kavala: 'need',
  chahiye: 'need',
  chaiye: 'need',
  cheyali: 'want to do',
  karna: 'want to do',
  karo: 'do',
  jana: 'go',
  vellali: 'go',
  poyali: 'go',
  naku: 'i need',
  naaku: 'i need',
  mujhe: 'i need',
  humko: 'we need',
  manam: 'we',
  naa: 'my',
  mera: 'my',
  meri: 'my',
  mere: 'my',
  ekkada: 'where',
  kahan: 'where',
  kaha: 'where',
  ela: 'how',
  kaise: 'how',
  entha: 'how much',
  kitna: 'how much',
  avunu: 'yes',
  ha: 'yes',
  haan: 'yes',
  haa: 'yes',
  sare: 'yes',
  theek: 'yes',
  thik: 'yes',
  vaddu: 'no',
  nahi: 'no',
  nai: 'no',
  bndi: 'bike',
  bandi: 'bike',
  gaadi: 'car',
  gadi: 'car',
};

const TELUGU_HINTS = [
  'naku', 'naaku', 'kavali', 'chupinchu', 'chupinchandi', 'cheyali', 'vellali',
  'naa', 'ekkada', 'entha', 'ela', 'avunu', 'vaddu', 'sare', 'bandi', 'repu',
  'eroju', 'manam', 'poyali',
];

const HINDI_HINTS = [
  'mujhe', 'chahiye', 'chaiye', 'dikhao', 'batao', 'karo', 'karna', 'jana',
  'mera', 'meri', 'mere', 'kahan', 'kaha', 'kaise', 'kitna', 'haan', 'nahi',
  'kal', 'aaj', 'gaadi', 'sasta', 'paas',
];

export function detectLanguage(text) {
  const raw = String(text || '');
  if (/[\u0C00-\u0C7F]/.test(raw)) return 'te'; // Telugu script
  if (/[\u0900-\u097F]/.test(raw)) return 'hi'; // Devanagari script

  const tokens = raw.toLowerCase().split(/\s+/);
  let teScore = 0;
  let hiScore = 0;
  for (const t of tokens) {
    if (TELUGU_HINTS.includes(t)) teScore++;
    if (HINDI_HINTS.includes(t)) hiScore++;
  }
  if (teScore > hiScore && teScore > 0) return 'te-en';
  if (hiScore > teScore && hiScore > 0) return 'hi-en';
  return 'en';
}

export function normalizeText(text) {
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(/[^\w\s\u0900-\u097F\u0C00-\u0C7F₹,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned
    .split(' ')
    .map((w) => TYPO_MAP[w] || w)
    .join(' ');
}

function parseBudget(norm) {
  const match = norm.match(/(?:under|below|max|budget|rs|₹)?\s*(\d+(?:\.\d+)?)\s*(k)?\b/);
  if (!match) return null;
  // Avoid confusing "3 days" or "4 seats" with budget unless ₹/k/under/budget is present
  const full = norm;
  const hasMoneyCue = /(?:under|below|max|budget|rs|₹|\d+k\b)/.test(full);
  if (!hasMoneyCue) return null;
  let val = Number(match[1]);
  if (match[2] === 'k') val *= 1000;
  return Number.isFinite(val) && val > 0 ? val : null;
}

function parseDays(norm) {
  const m = norm.match(/(\d+)\s*(?:day|days|night|nights|d)\b/);
  return m ? Math.min(30, Math.max(1, parseInt(m[1], 10))) : null;
}

function parsePeople(norm) {
  const frnds = norm.match(/(\d+)\s*(?:friend|friends)\b/);
  if (frnds) return Math.min(10, parseInt(frnds[1], 10) + 1); // user + N friends
  const ppl = norm.match(/(\d+)\s*(?:people|person|persons|guest|guests|seat|seats|members|pax)\b/);
  if (ppl) return Math.min(10, Math.max(1, parseInt(ppl[1], 10)));
  return null;
}

function parseFromTo(rawNorm) {
  const fromTo = rawNorm.match(/\bfrom\s+([a-z0-9\s]{2,35}?)\s+to\s+([a-z0-9\s]{2,35}?)(?:\s+(?:today|tomorrow|next|under|for|by|on|in|with|\d)|$)/);
  if (fromTo) {
    return { origin: fromTo[1].trim(), destination: fromTo[2].trim() };
  }
  const toOnly = rawNorm.match(/\b(?:to|for|near|in|at|go)\s+([a-z0-9\s]{2,35}?)(?:\s+(?:today|tomorrow|next|under|with|by|cheapest|cheap|for\s+\d|\d+\s*(?:day|seat|hour|hr))|$)/);
  if (toOnly) {
    const candidate = toOnly[1].trim();
    if (!['me', 'my', 'do', 'go', 'book', 'find', 'show', 'ride', 'parking'].includes(candidate)) {
      return { origin: null, destination: candidate };
    }
  }
  return { origin: null, destination: null };
}

export function analyzeMessage(message, prevContext = {}) {
  const language = detectLanguage(message);
  const norm = normalizeText(message);

  const isAffirmative = /^(yes|yeah|yep|confirm|ok|okay|sure|proceed|do it|book it|go ahead)\b/.test(norm);
  const isNegative = /^(no|nope|cancel|stop|dont|don't|abort)\b/.test(norm) && norm.split(' ').length <= 3;

  const intents = [];
  const hasParking = /\b(parking|park|slot|garage)\b/.test(norm);
  const hasAddParking = hasParking && /\b(add|list|offer|post|create|host|rent|my space)\b/.test(norm);
  const hasCancel = /\b(cancel)\b/.test(norm);
  const hasMyBookings = /\b(my booking|my bookings|my ride|my rides|my parking|not showing|booking status|show booking|bookings)\b/.test(norm);
  const hasPlanTrip = /\b(plan|itinerary|trip|days|day|vacation|holiday|visit)\b/.test(norm) && !/\b(ride|parking)\b/.test(norm);
  const hasOfferRide = /\b(offer ride|host ride|publish ride|add ride|post ride|become host|driver kyc)\b/.test(norm);
  const hasHowTo = /\b(how|help|explain|what is|where|support|issue|problem|sos|safety|contact)\b/.test(norm);
  const hasRideSearch = /\b(ride|carpool|bikepool|bike|car|seat|go to|commute|travel)\b/.test(norm) && !hasParking && !hasOfferRide;
  const hasBookAction = /\b(book|reserve|request seat)\b/.test(norm);

  if (prevContext.pendingAction && (isAffirmative || isNegative)) {
    intents.push(isAffirmative ? 'CONFIRM_PENDING' : 'DECLINE_PENDING');
  } else {
    if (hasCancel && (hasMyBookings || /\bbooking\b/.test(norm) || prevContext.lastBookingId)) {
      intents.push('CANCEL_BOOKING');
    }
    if (hasAddParking) intents.push('ADD_PARKING_HELP');
    else if (hasParking) intents.push('SEARCH_PARKING');

    if (hasMyBookings && !hasCancel) intents.push('MY_BOOKINGS');
    if (hasOfferRide) intents.push('OFFER_RIDE_HELP');
    if (hasPlanTrip) intents.push('PLAN_TRIP');
    if (hasRideSearch) intents.push('SEARCH_RIDES');
    if (hasBookAction && !hasParking && !hasRideSearch && prevContext.selectedRideId) {
      intents.push('PREPARE_BOOK_RIDE');
    }
    if (hasHowTo && intents.length === 0) intents.push('APP_HELP');
    if (intents.length === 0) {
      // Follow-up modification like "make it 5 days" or "for bike"
      if (parseDays(norm) && prevContext.lastIntent === 'PLAN_TRIP') intents.push('PLAN_TRIP');
      else if (/\b(bike|car)\b/.test(norm) && prevContext.lastIntent === 'SEARCH_RIDES') intents.push('SEARCH_RIDES');
      else if (/\b(bike|car|other)\b/.test(norm) && prevContext.lastIntent === 'SEARCH_PARKING') intents.push('SEARCH_PARKING');
      else intents.push('GENERAL_ASSIST');
    }
  }

  const { origin, destination } = parseFromTo(norm);
  const mode = /\b(bike|bikepool|scooter|two wheeler)\b/.test(norm)
    ? 'bike'
    : /\b(car|carpool|cab)\b/.test(norm)
      ? 'car'
      : null;
  const budget = parseBudget(norm);
  const days = parseDays(norm);
  const people = parsePeople(norm);
  const dateHint = /\btomorrow\b/.test(norm)
    ? 'tomorrow'
    : /\btoday\b/.test(norm)
      ? 'today'
      : /\bnext week\b/.test(norm)
        ? 'next_week'
        : null;

  return {
    language,
    normalized: norm,
    intents,
    entities: {
      origin,
      destination,
      mode,
      budget,
      days,
      people,
      dateHint,
    },
  };
}
