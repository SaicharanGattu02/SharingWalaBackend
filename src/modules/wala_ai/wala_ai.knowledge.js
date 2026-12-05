/**
 * Grounded Application Knowledge Base for SharingWala (Wala AI).
 * Strictly reflects verified features, routes, and business rules in the codebase.
 */

export const SHARINGWALA_KB = [
  {
    id: 'ride_search_book',
    title: 'Find & Book a Ride (Carpool / Bikepool)',
    keywords: ['ride', 'book', 'carpool', 'bikepool', 'seat', 'commute', 'travel', 'search', 'cab', 'bike', 'car'],
    route: '/search',
    routeLabel: 'Search Rides',
    steps: [
      'Open the Search tab (or tell me your pickup, drop, and whether you prefer Carpool or Bikepool).',
      'Pick a matching ride and review the host, stops, seats, and fare.',
      'Tap Request Seat — only the rider receives your request notification.',
      'Once accepted, you get a notification and can track the ride live in My Rides.',
    ],
    notes: 'For safety, mobile numbers are hidden; you can use in-app chat and in-app voice/video calls.',
  },
  {
    id: 'offer_ride',
    title: 'Offer a Ride (Host / Driver)',
    keywords: ['offer', 'host', 'driver', 'publish', 'post ride', 'earn', 'kyc', 'license', 'vehicle'],
    route: 'wala_offer_ride_sheet',
    routeLabel: 'Offer a Ride',
    steps: [
      'Switch to Driver/Host mode in Profile or tap Offer Ride.',
      'Complete Driver KYC (Driving License + selfie) in Profile -> Driver KYC if not yet verified.',
      'Add your Car or Bike under Profile -> Vehicles.',
      'Set origin, destination, stops, departure time, seats, and price per seat, then publish.',
    ],
    notes: 'Driver KYC is required only for hosting carpool/bikepool rides.',
  },
  {
    id: 'parking_add',
    title: 'Add Parking Slot (List Your Space)',
    keywords: ['add parking', 'list parking', 'parking slot', 'rent parking', 'my space', 'host parking', 'parking'],
    route: '/parking/add',
    routeLabel: 'Add Parking Slot',
    steps: [
      'Open Profile -> Vehicle Parking -> Add Parking Slot.',
      'Pick your parking location on Google Maps and confirm the address.',
      'Select supported vehicle types (Bike, Car, Other) and enter hourly price (₹/hr).',
      'Optionally add photos and a short description, then tap Publish Parking Slot.',
    ],
    notes: 'Booking a parking space requires approved Parking KYC (Aadhaar photo, live selfie, and verified phone).',
  },
  {
    id: 'parking_book',
    title: 'Park Your Vehicle (Find & Book Parking)',
    keywords: ['park', 'parking', 'find parking', 'book parking', 'parking near', 'garage', 'spot', 'vacate', 'kyc'],
    route: '/parking/find',
    routeLabel: 'Find Parking',
    steps: [
      'Open Profile -> Vehicle Parking -> Park Your Vehicle (or ask me to find parking near a place).',
      'Complete Parking KYC once with your Aadhaar photo, live camera selfie, and verified phone number.',
      'Filter by Bike, Car, or Other and search by area or landmark.',
      'Select a slot, choose an Hourly, Weekly, or Monthly plan (with automatic discounts on weekly/monthly), check the total amount, and tap Book space.',
      'Use the in-app Call button on the details page to contact the host without sharing phone numbers.',
    ],
    notes: 'Parking KYC approval is required to park. You can cancel upcoming bookings or vacate an active parking space anytime in My Parking.',
  },
  {
    id: 'stranger_mode',
    title: 'Stranger Mode (Social Trips, Plans & Meetups)',
    keywords: ['stranger', 'trip', 'group', 'meetup', 'plan', 'weekend', 'manali', 'goa', 'reel', 'friends'],
    route: '/stranger-mode',
    routeLabel: 'Open Stranger Mode',
    steps: [
      'Open the Stranger tab from the bottom navigation.',
      'Browse or post group trips, weekend travel plans, or local meetups.',
      'Request to join a trip; once the organizer accepts, coordinate in the trip group chat.',
    ],
    notes: 'Great for outstation trips, group travel, and meeting verified commuters.',
  },
  {
    id: 'my_rides',
    title: 'My Rides & Live Tracking',
    keywords: ['my ride', 'booking', 'bookings', 'history', 'track', 'live', 'cancel', 'not showing'],
    route: '/my-rides',
    routeLabel: 'Open My Rides',
    steps: [
      'Open the My Rides tab to see History, Recurring, and Requested/Offered rides.',
      'Tap an accepted or active ride to open Live Tracking on the 3D map.',
    ],
    notes: 'For parking reservations, check Profile -> My Parking & Bookings.',
  },
  {
    id: 'safety_sos',
    title: 'Safety, SOS & Trusted Contacts',
    keywords: ['sos', 'safety', 'emergency', 'trusted contact', 'help', 'support', 'ticket'],
    route: '/profile',
    routeLabel: 'Open Profile & Safety',
    steps: [
      'Open Profile -> Trusted contacts to add emergency contacts.',
      'Configure Safety & SOS preferences or reach Help & Customer Support in Profile -> Settings.',
    ],
    notes: 'During a live trip, an SOS button is always available on the top-right.',
  },
];

export function retrieveKnowledge(query) {
  const q = String(query || '').toLowerCase();
  const scored = SHARINGWALA_KB.map((entry) => {
    let score = 0;
    for (const kw of entry.keywords) {
      if (q.includes(kw)) score += kw.includes(' ') ? 3 : 2;
    }
    return { entry, score };
  }).filter((x) => x.score > 0);

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map((x) => x.entry);
}
