import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardSummary } from '../../src/modules/admin/dashboard-summary.js';

test('Dashboard distinguishes account and ride states and preserves unavailable SOS', () => {
  const stats = dashboardSummary({
    users: [{status:'ACTIVE',_count:8},{status:'BLOCKED',_count:3},{status:'SUSPENDED',_count:1}],
    drivers: [{verificationStatus:'APPROVED',_count:4},{verificationStatus:'REJECTED',_count:2}],
    rides: [{status:'FULL',_count:2},{status:'IN_PROGRESS',_count:3},{status:'CANCELLED',_count:4},{status:'COMPLETED',_count:1}],
    pendingDrivers:0, totalVehicles:8, pendingVehicles:1, totalBookings:6, openReports:2,
    totalCommunities:4, pendingParking:3, unresolvedSos:null
  });
  assert.deepEqual(stats.users,{total:12,active:8,suspended:1});
  assert.equal(stats.drivers.approved,4);
  assert.deepEqual(stats.rides,{active:5,completed:1,inProgress:3,total:10});
  assert.equal(stats.parking.pendingVerification,3);
  assert.deepEqual(stats.trustAndSafety,{unresolvedSos:null,openReports:2});
});
