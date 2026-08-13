const BRAZIL_UTC_OFFSET_HOURS = 3; // Brazil has not observed DST since 2019; fixed UTC-3.

export const today = () => {
  const localMs = Date.now() - BRAZIL_UTC_OFFSET_HOURS * 60 * 60 * 1000;
  return new Date(localMs).toISOString().slice(0, 10);
};
