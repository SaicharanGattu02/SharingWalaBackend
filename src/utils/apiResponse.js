/**
 * Standard success envelope: { statusCode, data, message, success[, meta] }.
 * `meta` (pagination, counts) is optional and additive, so existing clients that
 * read statusCode/data/message/success keep working unchanged.
 */
export class ApiResponse {
  constructor(statusCode, data, message = 'Success', meta = undefined) {
    this.statusCode = statusCode;
    this.data = data;
    this.message = message;
    this.success = statusCode < 400;
    if (meta !== undefined && meta !== null) this.meta = meta;
  }
}
