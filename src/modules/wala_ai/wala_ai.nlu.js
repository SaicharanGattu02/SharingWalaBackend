import { featureIntent } from './wala_ai.features.js';

/**
 * Multilingual NLU & Fuzzy Normalization Engine for Wala AI.
 * Supports English, Hindi, Hinglish, Telugu, Telugu-English, shorthand,
 * and automatic Levenshtein typo correction.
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
  tq: 'thanks',
  thnx: 'thanks',
  thx: 'thanks',
  tx: 'thanks',
  u: 'you',
  r: 'are',
  hw: 'how',
  wsup: 'whats up',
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
  cab: 'car',
  taxi: 'car',
  auto: 'bike',
  scooty: 'bike',
  scooter: 'bike',
  two_wheeler: 'bike',
  drop: 'drop',
  drp: 'drop',
  pikup: 'pickup',
  pckup: 'pickup',
  pick: 'pickup',
  resrv: 'reserve',
  reserv: 'reserve',
  slot: 'parking',
  slott: 'parking',
  veldham: 'go',
  chalo: 'go',
  chal: 'go',
  poda: 'go',
  plz: 'please',
  pls: 'please',
  asap: 'today',
  mrng: 'morning',
  evng: 'evening',
  nyt: 'night',
  hyd: 'hyderabad',
  blr: 'bengaluru',
  banglore: 'bengaluru',
  del: 'delhi',
  bom: 'mumbai',
  maa: 'chennai',
  sec: 'secunderabad',
  airprt: 'airport',
  rgia: 'airport',
  itinarary: 'itinerary',
  itinry: 'itinerary',
  itnry: 'itinerary',
  vacay: 'vacation',
  vacaton: 'vacation',
  wknd: 'weekend',
  budgt: 'budget',
  bgt: 'budget',
  ladak: 'ladakh',
  kashmr: 'kashmir',
  darjiling: 'darjeeling',
  rishkesh: 'rishikesh',
  kodai: 'kodaikanal',
  mahabaleswar: 'mahabaleshwar',
  andman: 'andaman',
  pondichery: 'pondicherry',
  pondi: 'pondicherry',
  swich: 'switch',
  swch: 'switch',
  profil: 'profile',
  profl: 'profile',
  drivr: 'driver',
  ridr: 'rider',
  pasenger: 'passenger',
  passngr: 'passenger',
  trck: 'track',
  trak: 'track',
  liv: 'live',
  emrgncy: 'emergency',
  rejet: 'rejected',
  rejct: 'rejected',
  aprov: 'approved',
  aprv: 'approved',
  pendng: 'pending',
  ern: 'earn',
  erning: 'earn',
};

// Domain dictionary for automatic Levenshtein typo correction
const FUZZY_VOCAB = [
  'ride', 'rides', 'carpool', 'bikepool', 'parking', 'book', 'booking', 'bookings',
  'cancel', 'stranger', 'strangers', 'meetup', 'meetups', 'plan', 'itinerary',
  'trip', 'trips', 'vacation', 'travel', 'weekend', 'friends', 'cheap', 'budget',
  'offer', 'publish', 'tomorrow', 'today', 'support', 'safety', 'profile',
  'manali', 'hyderabad', 'hitech', 'gachibowli', 'madhapur', 'kondapur',
  'goa', 'ooty', 'araku', 'bangalore', 'kerala', 'coorg', 'munnar',
  'bike', 'car', 'other', 'reel', 'reels', 'hello', 'thanks',
];

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

function fuzzyCorrectWord(word) {
  if (TYPO_MAP[word]) return TYPO_MAP[word];
  if (word.length < 4 || /^\d+$/.test(word)) return word;
  if (FUZZY_VOCAB.includes(word)) return word;

  let best = word;
  let bestDist = word.length >= 6 ? 2 : 1;
  for (const candidate of FUZZY_VOCAB) {
    const d = levenshtein(word, candidate);
    if (d <= bestDist) {
      bestDist = d;
      best = candidate;
      if (d === 1) break;
    }
  }
  return best;
}

const TELUGU_HINTS = [
  'naku', 'naaku', 'kavali', 'chupinchu', 'chupinchandi', 'cheyali', 'vellali',
  'naa', 'ekkada', 'entha', 'ela', 'avunu', 'vaddu', 'sare', 'bandi', 'repu',
  'eroju', 'manam', 'poyali', 'unnav', 'unaru',
];

const HINDI_HINTS = [
  'mujhe', 'chahiye', 'chaiye', 'dikhao', 'batao', 'karo', 'karna', 'jana',
  'mera', 'meri', 'mere', 'kahan', 'kaha', 'kaise', 'kitna', 'haan', 'nahi',
  'kal', 'aaj', 'gaadi', 'sasta', 'paas', 'hal', 'ho',
];

export function detectLanguage(text) {
  const raw = String(text || '');
  if (/[\u0C00-\u0C7F]/.test(raw)) return 'te';
  if (/[\u0900-\u097F]/.test(raw)) return 'hi';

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
    .map((w) => fuzzyCorrectWord(w))
    .join(' ');
}

function parseBudget(norm) {
  const kMatch = norm.match(/\b(\d+(?:\.\d+)?)\s*k\b/);
  if (kMatch) {
    const val = Number(kMatch[1]) * 1000;
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  const cueMatch = norm.match(/(?:under|below|max|budget|rs|₹)\s*(\d+(?:\.\d+)?)\b/);
  if (!cueMatch) return null;
  const val = Number(cueMatch[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function parseDays(norm) {
  const m = norm.match(/(\d+)\s*(?:day|days|night|nights|d)\b/);
  if (m) return Math.min(30, Math.max(1, parseInt(m[1], 10)));
  if (/\bweekend\b/.test(norm)) return 2;
  return null;
}

function parsePeople(norm) {
  const frnds = norm.match(/(\d+)\s*(?:friend|friends)\b/);
  if (frnds) return Math.min(10, parseInt(frnds[1], 10) + 1);
  const ppl = norm.match(/(\d+)\s*(?:people|person|persons|guest|guests|seat|seats|members|pax)\b/);
  if (ppl) return Math.min(10, Math.max(1, parseInt(ppl[1], 10)));
  if (/\bsolo\b/.test(norm)) return 1;
  if (/\bcouple\b/.test(norm)) return 2;
  if (/\bfamily\b/.test(norm)) return 4;
  return null;
}

const KNOWN_DESTINATIONS = [
  'manali', 'goa', 'ooty', 'araku', 'bangalore', 'bengaluru', 'kerala', 'coorg', 'munnar',
  'hyderabad', 'hitech city', 'gachibowli', 'madhapur', 'kondapur', 'ladakh',
  'pondicherry', 'rishikesh', 'jaipur', 'udaipur', 'vizag', 'tirupati',
  'spiti', 'tawang', 'corbett', 'kodaikanal', 'kaziranga', 'puri', 'konark',
  'khajuraho', 'mahabaleshwar', 'kanyakumari', 'pushkar', 'chikmagalur',
  'jodhpur', 'andaman', 'shillong', 'varkala', 'mcleodganj', 'kasol', 'hampi',
  'amritsar', 'alleppey', 'ranthambore', 'gangtok', 'sikkim', 'darjeeling',
  'srinagar', 'gulmarg', 'kashmir', 'auli', 'kutch', 'agra', 'mussoorie',
  'jaisalmer', 'shimla', 'varanasi', 'lonavala',
];

function parseFromTo(rawNorm) {
  const pickupDrop = rawNorm.match(/\bpickup\s+([a-z0-9\s]{2,35}?)\s+(?:drop|to)\s+([a-z0-9\s]{2,35}?)(?:\s+(?:today|tomorrow|next|under|for|by|on|in|with|\d)|$)/);
  if (pickupDrop) {
    return { origin: pickupDrop[1].trim(), destination: pickupDrop[2].trim() };
  }
  const fromTo = rawNorm.match(/\bfrom\s+([a-z0-9\s]{2,35}?)\s+to\s+([a-z0-9\s]{2,35}?)(?:\s+(?:today|tomorrow|next|under|for|by|on|in|with|\d)|$)/);
  if (fromTo) {
    return { origin: fromTo[1].trim(), destination: fromTo[2].trim() };
  }
  const bareXtoY = rawNorm.match(/^([a-z0-9\s]{2,30}?)\s+to\s+([a-z0-9\s]{2,30}?)(?:\s+(?:today|tomorrow|next|under|for|by|on|in|with|\d)|$)/);
  if (bareXtoY) {
    const left = bareXtoY[1].trim();
    const stopwords = ['want', 'need', 'i need', 'book', 'find', 'show', 'ride', 'bike', 'car', 'go', 'looking', 'search', 'trip', 'getaway', 'vacation', 'plan', 'itinerary', 'weekend', 'solo', 'couple', 'family'];
    if (!stopwords.some((sw) => left === sw || left.endsWith(` ${sw}`))) {
      return { origin: left, destination: bareXtoY[2].trim() };
    }
  }
  const toOnly = rawNorm.match(/\b(?:to|for|near|in|at|go)\s+([a-z0-9\s]{2,35}?)(?:\s+(?:today|tomorrow|next|under|with|by|cheapest|cheap|for\s+\d|\d+\s*(?:day|seat|hour|hr))|$)/);
  if (toOnly) {
    const candidate = toOnly[1].trim();
    if (!['me', 'my', 'do', 'go', 'book', 'find', 'show', 'ride', 'parking', 'stranger', 'strangers'].includes(candidate)) {
      return { origin: null, destination: candidate };
    }
  }
  for (const dest of KNOWN_DESTINATIONS) {
    if (rawNorm.includes(dest)) {
      return { origin: null, destination: dest.replace(/\b\w/g, (c) => c.toUpperCase()) };
    }
  }
  return { origin: null, destination: null };
}

export function analyzeMessage(message, prevContext = {}) {
  const language = detectLanguage(message);
  const norm = normalizeText(message);

  const isAffirmative = /^(yes|yeah|yep|confirm|ok|okay|sure|proceed|do it|book it|go ahead)\b/.test(norm);
  const isNegative = /^(no|nope|cancel|stop|dont|don't|abort)\b/.test(norm) && norm.split(' ').length <= 3;

  const isHowAreYou = /\b(how are you|how r u|how are u|kaise ho|kya hal|ela unnav|ela unnaru|bagunnava|whats up|what up)\b/.test(norm);
  const isGreeting = /^(hi|hello|hey|namaste|namaskaram|hola|good morning|good evening|good afternoon)\b/.test(norm) && norm.split(' ').length <= 4;
  const isThanks = /\b(thanks|thank you|dhanyavad|shukriya)\b/.test(norm);

  const intents = [];
  const hasStranger = /\b(stranger|strangers|meetup|meetups|reel|reels|group trip|solo|buddy|companion)\b/.test(norm);
  const hasPostStranger = hasStranger && /\b(post|create|add|host|start|organize)\b/.test(norm);
  const hasBudgetPlanner = /\b(trip budget planner|budget planner|globe planner|weather|budget trip)\b/.test(norm);
  const hasParking = /\b(parking|park|slot|slots|garage|valet|spot)\b/.test(norm);
  const hasAddParking = hasParking && /\b(add|list|offer|post|create|host|rent|my space)\b/.test(norm);
  const hasCancel = /\b(cancel|abort|drop booking|remove booking)\b/.test(norm);
  const hasMyBookings = /\b(my booking|my bookings|my ride|my rides|my parking|not showing|booking status|show booking|bookings|booking history|upcoming ride)\b/.test(norm);
  const hasPlanTrip =
    (/\b(plan|itinerary|trip|trips|days|day|vacation|holiday|visit|weekend|getaway|explore|suggest)\b/.test(norm) &&
      !/\b(ride|parking|stranger|strangers|live trip|track)\b/.test(norm)) ||
    (KNOWN_DESTINATIONS.some((d) => norm.includes(d)) &&
      /\b(day|days|friends|budget|under|trip|plan|solo|couple|family|weekend)\b/.test(norm)) ||
    Boolean(parseBudget(norm) && /\b(where|suggest|places|destinations|trip|travel)\b/.test(norm));
  const hasSwitchRole = /\b(switch to rider|switch to driver|switch to passenger|switch to user|switch profile|change profile|rider mode|driver mode|passenger mode|user mode)\b/.test(norm);
  const hasSafetySos = /\b(sos|emergency|panic|unsafe|police|accident)\b/.test(norm);
  const hasLiveTrip = /\b(live trip|track ride|track my ride|track driver|where is my ride|active ride|ongoing ride)\b/.test(norm);
  const hasKycCheck =
    /\b(kyc|license|licence|driving license|verification|verified|rejected|rejection|approved)\b/.test(norm) &&
    !/\b(offer ride|offer a ride|publish ride)\b/.test(norm);
  const hasOfferRide = /\b(offer ride|offer a ride|offer bike|offer car|offer carpool|offer bikepool|host ride|publish ride|add ride|post ride|become host|share my car|share my bike)\b/.test(norm);
  const hasHowTo = /\b(how|help|explain|what is|where|support|issue|problem|sos|safety|contact)\b/.test(norm);
  const hasBookAction = /\b(book|booking|reserve|request seat|need ride|want ride|take me)\b/.test(norm);
  const hasRideSearch =
    (/\b(ride|rides|carpool|bikepool|bike|car|seat|seats|go to|commute|travel|pickup|drop|drop me|pick me)\b/.test(norm) &&
      !hasParking &&
      !hasOfferRide &&
      !hasStranger) ||
    (hasBookAction && !hasParking && !hasStranger && !hasMyBookings && !hasCancel) ||
    Boolean(parseFromTo(norm).origin && parseFromTo(norm).destination);

  const feature = featureIntent(message, prevContext.lastIntent);
  if (feature && hasSafetySos) {
    intents.push('SAFETY_SOS');
  } else if (feature) {
    intents.push(feature);
  } else if (prevContext.pendingAction && (isAffirmative || isNegative)) {
    intents.push(isAffirmative ? 'CONFIRM_PENDING' : 'DECLINE_PENDING');
  } else {
    if (hasCancel && (hasMyBookings || /\bbooking\b/.test(norm) || prevContext.lastBookingId)) {
      intents.push('CANCEL_BOOKING');
    }
    if (hasPostStranger) intents.push('POST_STRANGER_HELP');
    else if (hasStranger) intents.push('STRANGER_DISCOVER');

    if (hasAddParking) intents.push('ADD_PARKING_HELP');
    else if (hasParking) intents.push('SEARCH_PARKING');

    if (hasMyBookings && !hasCancel) intents.push('MY_BOOKINGS');
    if (hasSafetySos) intents.push('SAFETY_SOS');
    if (hasSwitchRole) intents.push('SWITCH_ROLE');
    if (hasLiveTrip) intents.push('LIVE_TRIP_HELP');
    if (hasKycCheck) intents.push('CHECK_KYC_STATUS');
    if (hasOfferRide) intents.push('OFFER_RIDE_HELP');
    if (hasMyBookings && !hasCancel && !hasLiveTrip) intents.push('MY_BOOKINGS');
    if (hasBudgetPlanner) intents.push('TRIP_BUDGET_PLANNER');
    else if (hasPlanTrip) intents.push('PLAN_TRIP');
    if (hasBookAction && !hasParking && !hasStranger && prevContext.selectedRideId && !parseFromTo(norm).destination && !parseFromTo(norm).origin && !/\b(ride|bike|car|new|another)\b/.test(norm)) {
      intents.push('PREPARE_BOOK_RIDE');
    } else if (hasRideSearch) {
      intents.push('SEARCH_RIDES');
    }

    if (intents.length === 0) {
      if (isHowAreYou) intents.push('HOW_ARE_YOU');
      else if (isGreeting) intents.push('GREETING');
      else if (isThanks) intents.push('THANKS');
      else if (hasHowTo) intents.push('APP_HELP');
      else if (parseDays(norm) && prevContext.lastIntent === 'PLAN_TRIP') intents.push('PLAN_TRIP');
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
