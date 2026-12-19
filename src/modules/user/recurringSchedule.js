// RecurringRide describes a timetable. Only a generated Ride can take a seat request.
export const scheduleInclude = {
  driver: {
    select: {
      userId: true, averageRating: true, totalRidesOffered: true, verificationStatus: true,
      user: { select: { displayName: true, avatarUrl: true } },
    },
  },
  vehicle: { select: { vehicleType: true, make: true, model: true, color: true } },
};

export function scheduleDetails(rec) {
  let days = [];
  try {
    const value = typeof rec.daysOfWeek === 'string' ? JSON.parse(rec.daysOfWeek) : rec.daysOfWeek;
    if (Array.isArray(value)) days = value.filter(day => typeof day === 'string' && day.trim());
  } catch {
    // A legacy weekday value may be missing or invalid. Do not invent operating days.
  }
  const { driver, vehicle } = rec;
  return {
    id: rec.id, rideType: 'recurring', scheduleOnly: true,
    driverId: driver.userId, driverName: driver.user.displayName || 'Driver',
    driverAvatar: driver.user.avatarUrl || '',
    rating: Number(driver.averageRating || 0), totalRides: driver.totalRidesOffered || 0,
    isVerified: driver.verificationStatus === 'APPROVED',
    origin: rec.startLocationName, destination: rec.endLocationName,
    departureTime: rec.departureTime, returnTime: rec.returnTime,
    date: days.length ? 'Recurring (' + days.join(', ') + ')' : 'Recurring schedule',
    mode: vehicle.vehicleType === 'BIKE' ? 'bikepool' : 'carpool',
    vehicleName: [vehicle.make, vehicle.model].filter(Boolean).join(' ') || vehicle.vehicleType,
    vehicleColor: vehicle.color || '', vehicleNumber: '',
    totalSeats: rec.totalSeats, availableSeats: rec.totalSeats,
    status: 'scheduled', isExpired: false, isWomenOnly: false,
    notes: '', meetingPoint: '', communityName: null, pickupFlexibility: '',
    pricePerSeat: 0, price: 0, isFree: false, pricingType: 'UNCONFIRMED',
    requestStatus: 'none', bookingStatus: 'none', isRequestSent: false,
    userBooking: null, stopsTimeline: [], canSubmitFeedback: false,
    isFeedbackSubmitted: false, userFeedback: null,
  };
}

export async function findSchedule(db, id) {
  const schedule = await db.recurringRide.findFirst({
    where: { id, isActive: true, endDate: { gte: new Date() } },
    include: scheduleInclude,
  });
  return schedule ? scheduleDetails(schedule) : null;
}
