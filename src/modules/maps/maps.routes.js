import { Router } from 'express';
import { authenticate, optionalAuthenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  autocompleteSchema,
  placeDetailsSchema,
  reverseGeocodeSchema,
  geocodeSchema,
  computeRouteSchema,
  saveRecentSearchSchema,
  deleteRecentSearchSchema,
} from './maps.validation.js';
import * as mapsController from './maps.controller.js';

const router = Router();

router.post(
  '/autocomplete',
  optionalAuthenticate,
  validate(autocompleteSchema),
  mapsController.autocomplete
);

router.get(
  '/place-details',
  optionalAuthenticate,
  validate(placeDetailsSchema),
  mapsController.getPlaceDetails
);

router.get(
  '/reverse-geocode',
  optionalAuthenticate,
  validate(reverseGeocodeSchema),
  mapsController.reverseGeocode
);

router.get(
  '/geocode',
  optionalAuthenticate,
  validate(geocodeSchema),
  mapsController.geocode
);

router.post(
  '/route',
  optionalAuthenticate,
  validate(computeRouteSchema),
  mapsController.computeRoute
);

router.get(
  '/recent-searches',
  authenticate,
  mapsController.getRecentSearches
);

router.post(
  '/recent-searches',
  authenticate,
  validate(saveRecentSearchSchema),
  mapsController.saveRecentSearch
);

router.delete(
  '/recent-searches/:id',
  authenticate,
  validate(deleteRecentSearchSchema),
  mapsController.deleteRecentSearch
);

router.delete(
  '/recent-searches',
  authenticate,
  mapsController.clearRecentSearches
);

export default router;
