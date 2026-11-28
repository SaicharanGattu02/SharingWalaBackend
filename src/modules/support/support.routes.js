import { Router } from 'express';
import { validate } from '../../middlewares/validate.middleware.js';
import { optionalAuthenticate } from '../../middlewares/auth.middleware.js';
import { authenticateAdmin } from '../../middlewares/adminAuth.middleware.js';
import { createRateLimiter } from '../../middlewares/rateLimit.middleware.js';
import { contactSupportSchema } from './support.validation.js';
import * as supportController from './support.controller.js';

const router = Router();

// Spam protection for the public contact form. Keyed by IP + email/phone so
// many different people sending through the website's server aren't blocked
// together, while one sender can't flood the support inbox.
const contactLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many messages sent. Please wait a few minutes before trying again.',
  keyGenerator: (req) =>
    `${req.ip || 'unknown'}|${String(req.body?.email || req.body?.phone || '').toLowerCase()}`,
});

// Retrieve support info, helplines, working hours & FAQs
router.get('/', supportController.getSupportInfo);
router.get('/info', supportController.getSupportInfo);

// Submit appeal / contact ticket (accessible even for inactive users)
router.post(
  '/contact',
  contactLimiter,
  optionalAuthenticate,
  validate(contactSupportSchema),
  supportController.submitContactTicket
);
router.post(
  '/ticket',
  contactLimiter,
  optionalAuthenticate,
  validate(contactSupportSchema),
  supportController.submitContactTicket
);

// List tickets (admin only)
router.get('/tickets', authenticateAdmin, supportController.listTickets);

export default router;
