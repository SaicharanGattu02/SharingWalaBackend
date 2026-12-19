/**
 * "bharath kumar" -> "Bharath Kumar". Only the first letter of each word
 * changes, so names like "McLaren" stay as typed. Used for display only.
 */
export const nameCase = (name) =>
  typeof name === 'string'
    ? name.trim().replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase())
    : name;
