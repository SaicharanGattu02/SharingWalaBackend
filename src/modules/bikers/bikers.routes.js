import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createBikerTripSchema,
  updateBikerTripSchema,
  joinBikerTripSchema,
  respondBikerRequestSchema,
} from './bikers.validation.js';
import * as bikersController from './bikers.controller.js';

const router = Router();

router.get('/trips', optionalAuthenticate, bikersController.getBikerTrips);
router.get('/trips/:id', optionalAuthenticate, bikersController.getBikerTripById);
router.post('/trips', authenticate, validate(createBikerTripSchema), bikersController.createBikerTrip);
router.put('/trips/:id', authenticate, validate(updateBikerTripSchema), bikersController.updateBikerTrip);
router.delete('/trips/:id', authenticate, bikersController.deleteBikerTrip);

// Join / Withdraw / Host Review (mirrors Stranger Trips flow)
router.post('/trips/:id/join', authenticate, validate(joinBikerTripSchema), bikersController.joinBikerTrip);
router.post('/trips/:id/request', authenticate, validate(joinBikerTripSchema), bikersController.joinBikerTrip);
router.post('/trips/:id/request/cancel', authenticate, bikersController.cancelBikerTripRequest);
router.get('/trips/:id/requests', authenticate, bikersController.getBikerTripRequests);
router.post('/trips/:id/requests/:requestId/respond', authenticate, validate(respondBikerRequestSchema), bikersController.respondToBikerTripRequest);
router.post('/trips/:id/requests/:requestId/accept', authenticate, validate(respondBikerRequestSchema), bikersController.respondToBikerTripRequest);
router.post('/trips/:id/requests/:requestId/reject', authenticate, validate(respondBikerRequestSchema), bikersController.respondToBikerTripRequest);

export default router;
