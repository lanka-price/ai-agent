import { createSocket } from 'node:dgram';

const tags = 'env:production,service:lankaprice-forecast';
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

async function activeForecastCount() {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!process.env.SUPABASE_URL || !key) throw new Error('Supabase read configuration missing');

  const url = new URL('/rest/v1/forecast_predictions', process.env.SUPABASE_URL);
  url.search = new URLSearchParams({
    select: 'forecast_id', status: 'eq.ACTIVE', target_date: `gte.${today}`, limit: '1',
  });
  const headers = { apikey: key, Prefer: 'count=exact' };
  if (key.startsWith('ey')) headers.Authorization = `Bearer ${key}`;

  const response = await fetch(url, { method: 'HEAD', headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Forecast table HTTP ${response.status}`);
  const count = response.headers.get('content-range')?.match(/\/(\d+)$/)?.[1];
  if (count === undefined) throw new Error('Forecast count unavailable');
  return Number(count);
}

function report(count) {
  const status = count === undefined ? 3 : count === 0 ? 2 : 0;
  const check = `_sc|lankaprice.forecast.available|${status}|#${tags}`;
  const payload = count === undefined ? check : `${check}\nlankaprice.forecast.active_rows:${count}|g|#${tags}`;
  const socket = createSocket('udp4');
  return new Promise((resolve, reject) => {
    socket.send(payload, 8125, '127.0.0.1', (error) => {
      socket.close();
      if (error) reject(error);
      else resolve();
    });
  });
}

let count;
try {
  count = await activeForecastCount();
  console.log(`Active forecast rows for ${today} onward: ${count}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
await report(count);
