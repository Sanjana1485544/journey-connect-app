export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
export const km = (n: number) => (n < 1 ? `${Math.round(n * 1000)} m` : `${n < 10 ? n.toFixed(1) : Math.round(n)} km`);
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export const day = (ms: number) => {
  const d = new Date(ms), t = new Date(), tom = new Date(t.getTime() + 864e5);
  return d.toDateString() === t.toDateString() ? 'Today' : d.toDateString() === tom.toDateString() ? 'Tomorrow' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
export const minutes = (m: number) => {
  const n = Math.round(m);
  return n < 1 ? 'under 1 min' : n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${n % 60} min`;
};
export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const STATUS = { open: 'Taking bookings', started: 'On the road', completed: 'Finished', cancelled: 'Cancelled' } as const;
