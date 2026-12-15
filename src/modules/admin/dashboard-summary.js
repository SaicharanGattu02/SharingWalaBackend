export function dashboardSummary({
  users, drivers, pendingDrivers, totalVehicles, pendingVehicles, rides,
  totalBookings, openReports, totalCommunities, pendingParking, unresolvedSos
}) {
  const count = (rows, ...statuses) => rows.reduce((sum, row) =>
    sum + (!statuses.length || statuses.includes(row.status ?? row.verificationStatus) ? row._count : 0), 0);
  const totalUsers = count(users);
  const activeUsers = count(users, 'ACTIVE');
  const totalDrivers = count(drivers);
  const activeRides = count(rides, 'PUBLISHED', 'FULL', 'IN_PROGRESS');
  const completedRides = count(rides, 'COMPLETED');
  return {
    parking: { pendingVerification: pendingParking },
    users: {
      total: totalUsers,
      active: activeUsers,
      suspended: count(users, 'SUSPENDED'),
    },
    drivers: {
      total: totalDrivers,
      pendingVerification: pendingDrivers,
      approved: count(drivers, 'APPROVED'),
    },
    vehicles: {
      total: totalVehicles,
      pendingVerification: pendingVehicles,
    },
    rides: {
      active: activeRides,
      completed: completedRides,
      inProgress: count(rides, 'IN_PROGRESS'),
      total: count(rides),
    },
    bookings: {
      total: totalBookings,
    },
    trustAndSafety: {
      unresolvedSos, openReports,
    },
    communities: {
      total: totalCommunities,
    },
  };
}
