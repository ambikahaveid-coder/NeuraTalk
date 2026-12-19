/** Offers (marketing) by SMS: TRAI promotional hours, 9:00 to 20:59 India time. */
export function promoSmsAllowedNow(now = new Date()): boolean {
  const istHour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return istHour >= 9 && istHour < 21;
}
