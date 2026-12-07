import { Router } from 'express';
import { requireAdminPermission } from '../../middlewares/adminAuth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import * as controller from './rewards.admin.controller.js';
import {
  listRedemptionsSchema,
  processRedemptionSchema,
  listStreaksSchema,
  listScratchCardsSchema,
  listTransactionsSchema,
  userRewardsSchema,
  adjustmentSchema,
} from './rewards.admin.validation.js';

/**
 * Admin: Driver Rewards (/api/v1/admin/rewards/...)
 * Mounted after authenticateAdmin in admin.routes.js.
 *
 *   GET   /stats                     -> KPIs, liability, payouts queue, 30-day series   [rewards.view]
 *   GET   /redemptions               -> payout queue (status, search, paging)            [rewards.view]
 *   PATCH /redemptions/:id/status    -> mark PAID (reference) or FAILED (auto-refund)    [rewards.manage]
 *   GET   /streaks                   -> driver streak board                              [rewards.view]
 *   GET   /scratch-cards             -> issued cards with amounts                        [rewards.view]
 *   GET   /transactions              -> full coin ledger                                 [rewards.view]
 *   GET   /users/:userId             -> one driver's balance, streak, cards, ledger      [rewards.view]
 *   POST  /adjustments               -> manual +/- coins with reason                     [rewards.manage]
 */
const router = Router();
const view = requireAdminPermission('rewards.view');
const manage = requireAdminPermission('rewards.manage');

router.get('/stats', view, controller.getStats);
router.get('/redemptions', view, validate(listRedemptionsSchema), controller.listRedemptions);
router.patch('/redemptions/:id/status', manage, validate(processRedemptionSchema), controller.processRedemption);
router.get('/streaks', view, validate(listStreaksSchema), controller.listStreaks);
router.get('/scratch-cards', view, validate(listScratchCardsSchema), controller.listScratchCards);
router.get('/transactions', view, validate(listTransactionsSchema), controller.listTransactions);
router.get('/users/:userId', view, validate(userRewardsSchema), controller.getUserRewards);
router.post('/adjustments', manage, validate(adjustmentSchema), controller.createAdjustment);

export default router;
