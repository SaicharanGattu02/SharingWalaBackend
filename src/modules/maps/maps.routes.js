import { Router } from 'express';
import { optionalAuthenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  autocompleteSchema,
  placeDetailsSchema,
  reverseGeocodeSchema,
  geocodeSchema,
  computeRouteSchema,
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

export default router;
