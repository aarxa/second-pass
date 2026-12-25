// Keeps the Render server awake while the portfolio is under review.
//
// Render's free plan puts the server to sleep after about 15 minutes without a request, and
// waking it takes about a minute. This Netlify scheduled function pings the health check (which
// never touches the database) every 5 minutes, so new shaders, forks and live editing never wait.
// It replaced a GitHub Actions schedule: GitHub ran that one only every few hours, and Render
// answered some of its runs with 429.
//
// After AWAKE_UNTIL it does nothing, so the free plan's 750 hours a month are only spent during
// the window. Change the date to move the window.

const AWAKE_UNTIL = '2027-01-17';
const HEALTH_URL = 'https://shaderlab.onrender.com/api/health';

export default async () => {
  if (new Date().toISOString().slice(0, 10) > AWAKE_UNTIL) {
    console.log(`Past ${AWAKE_UNTIL}: leaving the server to sleep.`);
    return;
  }
  try {
    // A sleeping server takes longer than a scheduled function may run; the request still wakes
    // it, and the next ping finds it up.
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(25_000) });
    console.log(`health ${res.status}`);
  } catch (err) {
    console.log(`health did not answer in 25 s (waking?): ${err instanceof Error ? err.message : err}`);
  }
};

export const config = { schedule: '*/5 * * * *' };
