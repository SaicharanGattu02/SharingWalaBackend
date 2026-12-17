// Built-in expense categories. Books can add their own on top (ExpenseCategory).
// `icon` is a Material icon name the app maps to IconData; `color` is a hex.
// `forTypes` decides which defaults a book shows first (trip vs. daily life);
// every default is still usable everywhere.
export const DEFAULT_CATEGORIES = [
  { key: 'fuel', name: 'Fuel', icon: 'local_gas_station', color: '#F59E0B', forTypes: ['trip', 'solo'] },
  { key: 'food', name: 'Food & Drinks', icon: 'restaurant', color: '#EF4444', forTypes: ['trip', 'solo'] },
  { key: 'stay', name: 'Stay', icon: 'hotel', color: '#8B5CF6', forTypes: ['trip'] },
  { key: 'transport', name: 'Transport', icon: 'directions_bus', color: '#3B82F6', forTypes: ['trip', 'solo'] },
  { key: 'tolls_parking', name: 'Tolls & Parking', icon: 'toll', color: '#0EA5E9', forTypes: ['trip', 'solo'] },
  { key: 'tickets', name: 'Tickets & Entry', icon: 'confirmation_number', color: '#EC4899', forTypes: ['trip'] },
  { key: 'activities', name: 'Activities', icon: 'hiking', color: '#10B981', forTypes: ['trip'] },
  { key: 'shopping', name: 'Shopping', icon: 'shopping_bag', color: '#F97316', forTypes: ['trip', 'solo'] },
  { key: 'groceries', name: 'Groceries', icon: 'local_grocery_store', color: '#22C55E', forTypes: ['solo'] },
  { key: 'bills', name: 'Bills & Recharge', icon: 'receipt_long', color: '#6366F1', forTypes: ['solo'] },
  { key: 'rent', name: 'Rent', icon: 'home', color: '#A855F7', forTypes: ['solo'] },
  { key: 'health', name: 'Health', icon: 'medical_services', color: '#14B8A6', forTypes: ['solo', 'trip'] },
  { key: 'entertainment', name: 'Entertainment', icon: 'movie', color: '#E11D48', forTypes: ['solo'] },
  { key: 'vehicle', name: 'Vehicle & Repairs', icon: 'build', color: '#78716C', forTypes: ['solo', 'trip'] },
  { key: 'other', name: 'Other', icon: 'more_horiz', color: '#64748B', forTypes: ['trip', 'solo'] },
];

export const DEFAULT_CATEGORY_KEYS = new Set(DEFAULT_CATEGORIES.map((c) => c.key));

const KEYWORDS = {
  fuel: ['petrol', 'diesel', 'fuel', 'gas', 'cng', 'bunk', 'hp ', 'iocl', 'bpcl', 'shell', 'ev charg'],
  food: ['food', 'lunch', 'dinner', 'breakfast', 'snack', 'tea', 'chai', 'coffee', 'biryani', 'restaurant', 'dhaba', 'cafe', 'swiggy', 'zomato', 'pizza', 'juice', 'drinks', 'beer'],
  stay: ['hotel', 'stay', 'room', 'hostel', 'homestay', 'resort', 'airbnb', 'oyo', 'camp', 'tent', 'lodge'],
  transport: ['bus', 'train', 'cab', 'taxi', 'uber', 'ola', 'rapido', 'auto', 'metro', 'flight', 'ferry', 'boat', 'rent bike', 'rental'],
  tolls_parking: ['toll', 'fastag', 'parking'],
  tickets: ['ticket', 'entry', 'entrance', 'pass', 'permit', 'museum', 'fort'],
  activities: ['trek', 'rafting', 'paragliding', 'scuba', 'safari', 'ride', 'activity', 'guide', 'adventure'],
  shopping: ['shopping', 'souvenir', 'gift', 'clothes', 'amazon', 'flipkart', 'myntra'],
  groceries: ['grocery', 'groceries', 'vegetables', 'milk', 'bigbasket', 'blinkit', 'zepto', 'dmart', 'kirana'],
  bills: ['bill', 'electricity', 'recharge', 'wifi', 'internet', 'mobile', 'dth', 'water bill', 'gas bill', 'emi'],
  rent: ['rent', 'pg ', 'maintenance'],
  health: ['medicine', 'pharmacy', 'doctor', 'hospital', 'medical', 'gym', 'apollo'],
  entertainment: ['movie', 'netflix', 'prime', 'hotstar', 'spotify', 'game', 'concert', 'pvr', 'inox'],
  vehicle: ['service', 'repair', 'puncture', 'tyre', 'tire', 'oil change', 'mechanic', 'wash'],
};

/** Best-guess category key from an expense title (used when none is chosen). */
export const guessCategoryKey = (title = '') => {
  const t = ` ${String(title).toLowerCase()} `;
  for (const [key, words] of Object.entries(KEYWORDS)) {
    if (words.some((w) => t.includes(w))) return key;
  }
  return 'other';
};
