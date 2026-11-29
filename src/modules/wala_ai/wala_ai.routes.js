import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { chatSchema } from './wala_ai.validation.js';
import * as walaAiController from './wala_ai.controller.js';

const router = Router();
router.use(authenticate);

router.post('/chat', validate(chatSchema), walaAiController.chat);
router.get('/history', walaAiController.getHistory);
router.delete('/history', walaAiController.clearHistory);

export default router;
