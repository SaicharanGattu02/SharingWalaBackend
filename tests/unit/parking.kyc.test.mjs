import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../../src/config/db.js';
import {
  submitParkingKycSchema,
} from '../../src/modules/parking/parking.validation.js';
import {
  ensureParkingKycApproved,
  getParkingKycStatus,
  submitParkingKyc,
} from '../../src/modules/parking/parking.service.js';

test('submitParkingKycSchema validates 12-digit Aadhaar and strips spaces', () => {
  assert.throws(() =>
    submitParkingKycSchema.body.parse({
      aadhaarNumber: '12345',
      aadhaarPhotoUrl: '/uploads/a.jpg',
      selfieUrl: '/uploads/s.jpg',
    })
  );
  const parsed = submitParkingKycSchema.body.parse({
    aadhaarNumber: '1234 5678 9012',
    aadhaarPhotoUrl: '/uploads/a.jpg',
    selfieUrl: '/uploads/s.jpg',
  });
  assert.equal(parsed.aadhaarNumber, '123456789012');
});

test('ensureParkingKycApproved enforces status codes and passes when approved', async () => {
  const mkDb = (userRow) => ({
    user: { findUnique: async () => userRow },
  });

  await assert.rejects(
    () => ensureParkingKycApproved(mkDb({ phoneVerifiedAt: new Date(), parkingKyc: null }), 'u1'),
    (e) => e.statusCode === 400 && e.code === 'PARKING_KYC_REQUIRED'
  );

  await assert.rejects(
    () =>
      ensureParkingKycApproved(
        mkDb({ phoneVerifiedAt: new Date(), parkingKyc: { status: 'PENDING', phoneVerified: true } }),
        'u1'
      ),
    (e) => e.statusCode === 400 && e.code === 'PARKING_KYC_PENDING'
  );

  await assert.rejects(
    () =>
      ensureParkingKycApproved(
        mkDb({
          phoneVerifiedAt: new Date(),
          parkingKyc: { status: 'REJECTED', rejectedReason: 'Blurry Aadhaar', phoneVerified: true },
        }),
        'u1'
      ),
    (e) => e.statusCode === 400 && e.code === 'PARKING_KYC_REJECTED' && /Blurry Aadhaar/.test(e.message)
  );

  await assert.rejects(
    () =>
      ensureParkingKycApproved(
        mkDb({ phoneVerifiedAt: new Date(), parkingKyc: { status: 'SUSPENDED', phoneVerified: true } }),
        'u1'
      ),
    (e) => e.statusCode === 400 && e.code === 'PARKING_KYC_SUSPENDED'
  );

  await ensureParkingKycApproved(
    mkDb({ phoneVerifiedAt: new Date(), parkingKyc: { status: 'APPROVED', phoneVerified: true } }),
    'u1'
  );
});

test('getParkingKycStatus returns masked Aadhaar and phoneVerified flag', async () => {
  const prevFind = prisma.user.findUnique;
  prisma.user.findUnique = async () => ({
    id: 'u1',
    phone: '+919876543210',
    phoneVerifiedAt: new Date(),
    parkingKyc: {
      id: 'kyc_1',
      aadhaarNumber: '123456789012',
      aadhaarPhotoUrl: '/uploads/parking_kyc/aadhaar_u1.jpg',
      selfieUrl: '/uploads/parking_kyc/selfie_u1.jpg',
      phone: '+919876543210',
      phoneVerified: true,
      status: 'APPROVED',
      rejectedReason: null,
      verifiedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  try {
    const res = await getParkingKycStatus('u1');
    assert.equal(res.verificationStatus, 'APPROVED');
    assert.equal(res.isApproved, true);
    assert.equal(res.phoneVerified, true);
    assert.equal(res.aadhaarNumber, 'XXXX XXXX 9012');
    assert.equal(res.aadhaarLast4, '9012');
  } finally {
    prisma.user.findUnique = prevFind;
  }
});

test('submitParkingKyc blocks users without a verified phone number', async () => {
  const prevFind = prisma.user.findUnique;
  prisma.user.findUnique = async () => ({
    id: 'u2',
    phone: '+919876543210',
    phoneVerifiedAt: null,
    parkingKyc: null,
  });
  try {
    await assert.rejects(
      () =>
        submitParkingKyc('u2', {
          aadhaarNumber: '123456789012',
          aadhaarPhotoUrl: '/uploads/a.jpg',
          selfieUrl: '/uploads/s.jpg',
        }),
      (e) => e.statusCode === 400 && e.code === 'PHONE_VERIFICATION_REQUIRED'
    );
  } finally {
    prisma.user.findUnique = prevFind;
  }
});
