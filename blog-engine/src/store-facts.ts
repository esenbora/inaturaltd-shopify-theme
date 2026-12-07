/**
 * Free UK shipping starts at this basket value. It is the store's automatic
 * discount "Free Shipping Over £25" (read from the Admin API on 7 Dec 2026).
 * The blog kit (INature-Blog-Kiti/01-marka-ve-ses.md) still says £20; the
 * store wins. The writer's brand facts and the gate's shipping rule both read
 * this number, so they cannot drift apart again.
 */
export const FREE_SHIPPING_MIN_GBP = 25;
