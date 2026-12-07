import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { scratchCardSchema, redeemSchema } from './rewards.validation.js';
import * as rewardsController from './rewards.controller.js';

/**
 * Driver Rewards (/api/v1/rider/rewards/...)
 *   GET  /streak                       -> 5-day streak + today's Up/Down status
 *   GET  /wallet                       -> Wala Coin balance, scratch cards, ledger
 *   POST /scratch-cards/:cardId/scratch -> reveal a card and credit its coins
 *   POST /wallet/redeem                -> redeem coins (multiples of 1,000) to UPI
 */
const router = Router();

router.use(authenticate);

router.get('/streak', rewardsController.getStreak);
router.get('/wallet', rewardsController.getWallet);
router.post('/scratch-cards/:cardId/scratch', validate(scratchCardSchema), rewardsController.scratchCard);
router.post('/wallet/redeem', validate(redeemSchema), rewardsController.redeem);

export default router;
