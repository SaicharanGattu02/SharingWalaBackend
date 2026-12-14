import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  scratchCardSchema,
  redeemSchema,
  createUpiSchema,
  updateUpiSchema,
  deleteUpiSchema,
} from './rewards.validation.js';
import * as rewardsController from './rewards.controller.js';

/**
 * Driver Rewards (/api/v1/rider/rewards/...)
 *   GET    /streak                       -> 5-day streak + today's Up/Down status
 *   GET    /wallet                       -> Wala Coin balance, scratch cards, ledger
 *   POST   /scratch-cards/:cardId/scratch -> reveal a card and credit its coins
 *   POST   /wallet/redeem                -> redeem coins (multiples of 1,000) to UPI
 *   GET    /upis                         -> list saved UPI IDs
 *   POST   /upis                         -> add a saved UPI ID
 *   PATCH  /upis/:id                     -> update a saved UPI ID / default flag
 *   DELETE /upis/:id                     -> delete a saved UPI ID
 */
const router = Router();

router.use(authenticate);

router.get('/streak', rewardsController.getStreak);
router.get('/wallet', rewardsController.getWallet);
router.post('/scratch-cards/:cardId/scratch', validate(scratchCardSchema), rewardsController.scratchCard);
router.post('/wallet/redeem', validate(redeemSchema), rewardsController.redeem);

router.get('/upis', rewardsController.getSavedUpis);
router.post('/upis', validate(createUpiSchema), rewardsController.createSavedUpi);
router.patch('/upis/:id', validate(updateUpiSchema), rewardsController.updateSavedUpi);
router.delete('/upis/:id', validate(deleteUpiSchema), rewardsController.deleteSavedUpi);

export default router;
