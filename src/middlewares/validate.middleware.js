
export const validate = (schema) => (req, res, next) => {
  try {
    if (schema.body) {
      req.body = schema.body.parse(req.body);
    }
    if (schema.query) {
      const parsedQuery = schema.query.parse(req.query);
      Object.defineProperty(req, 'query', {
        value: parsedQuery,
        writable: true,
        configurable: true,
      });
    }
    if (schema.params) {
      const parsedParams = schema.params.parse(req.params);
      Object.defineProperty(req, 'params', {
        value: parsedParams,
        writable: true,
        configurable: true,
      });
    }
    next();
  } catch (error) {
    // ZodErrors go to the central error handler: same 400 + first-issue message
    // as before, plus code VALIDATION_ERROR and per-field details.
    next(error);
  }
};
