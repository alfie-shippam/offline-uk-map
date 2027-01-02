// Sunrise and sunset worked out on the device, so they need no internet.
// Standard sunrise equation: good to a few minutes, and it ignores hills on the horizon.
const RAD = Math.PI / 180;
const J2000 = 2451545, UNIX = 2440587.5, DAY = 864e5;

/** Sunrise and sunset on the calendar day of `date`, as { rise, set } Dates. */
export function sunTimes(date, lat, lon) {
  const n = Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12) / DAY + UNIX - J2000);
  const j = n - lon / 360;
  const M = (357.5291 + 0.98560028 * j) * RAD;
  const centre = 1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M);
  const sun = M + (centre + 180 + 102.9372) * RAD;
  const noon = J2000 + j + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * sun);
  const sinD = Math.sin(sun) * Math.sin(23.4397 * RAD);
  const cosH = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinD) / (Math.cos(lat * RAD) * Math.cos(Math.asin(sinD)));
  const half = Math.acos(Math.min(1, Math.max(-1, cosH))) / RAD / 360;
  const at = (julian) => new Date((julian - UNIX) * DAY);
  return { rise: at(noon - half), set: at(noon + half) };
}

export const isNight = (date, lat, lon) => { const { rise, set } = sunTimes(date, lat, lon); return date < rise || date > set; };
export const clock = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

const span = (ms) => {
  const m = Math.max(1, Math.round(ms / 6e4)), h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
};

/** How much light is left, or how long until there is some. */
export function daylight(now, lat, lon) {
  const { rise, set } = sunTimes(now, lat, lon);
  if (now < rise) return { rise, set, text: `Sunrise ${clock(rise)}, in ${span(rise - now)}` };
  if (now < set) return { rise, set, text: `Sunset ${clock(set)}, ${span(set - now)} of light left` };
  const next = sunTimes(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12), lat, lon).rise;
  return { rise, set, text: `Dark since ${clock(set)}, sunrise ${clock(next)}` };
}

/** A warning if you would get somewhere in the dark or close to it: "38 min before sunset". Otherwise null. */
export function arrivalLight(at, lat, lon) {
  const { rise, set } = sunTimes(at, lat, lon);
  if (at < rise) return `${span(rise - at)} before sunrise`;
  if (at > set) return `${span(at - set)} after sunset`;
  return set - at < 36e5 ? `${span(set - at)} before sunset` : null;
}
