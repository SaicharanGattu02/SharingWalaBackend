// Load test: fires concurrent GET requests at API endpoints and reports
// latency percentiles. No dependencies (Node 18+).
//
// Usage:
//   node scripts/load_test.mjs --base http://localhost:5000/api/v1 \
//     --token <JWT> --device <deviceId> --concurrency 20 --requests 200 \
//     /health /user/rides/my-rides /chat/conversations
//
// Run it before and after a change against the same server and data, then
// compare p50 / p95 / p99.

const args = process.argv.slice(2);
const opt = { base: 'http://localhost:5000/api/v1', concurrency: 20, requests: 200 };
const paths = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
  else paths.push(a);
}
if (!paths.length) paths.push('/health');

const headers = { Accept: 'application/json' };
if (opt.token) headers.Authorization = `Bearer ${opt.token}`;
if (opt.device) headers['X-Device-Id'] = opt.device;

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

const run = async (path) => {
  const total = Number(opt.requests);
  const times = [];
  const statuses = {};
  let next = 0;
  const worker = async () => {
    while (next < total) {
      next++;
      const t0 = performance.now();
      let status = 'ERR';
      try {
        const res = await fetch(opt.base + path, { headers, signal: AbortSignal.timeout(30000) });
        await res.arrayBuffer();
        status = res.status;
      } catch (e) {
        status = e.name === 'TimeoutError' ? 'TIMEOUT' : 'ERR';
      }
      times.push(performance.now() - t0);
      statuses[status] = (statuses[status] || 0) + 1;
    }
  };
  const started = performance.now();
  await Promise.all(Array.from({ length: Number(opt.concurrency) }, worker));
  const secs = (performance.now() - started) / 1000;
  times.sort((a, b) => a - b);
  const f = (n) => `${n.toFixed(0)}ms`;
  console.log(
    `${path.padEnd(40)} p50 ${f(pct(times, 50)).padStart(7)}  p95 ${f(pct(times, 95)).padStart(7)}  ` +
      `p99 ${f(pct(times, 99)).padStart(7)}  max ${f(times[times.length - 1]).padStart(7)}  ` +
      `${(total / secs).toFixed(1)} req/s  ${JSON.stringify(statuses)}`
  );
};

console.log(`Base ${opt.base} | concurrency ${opt.concurrency} | ${opt.requests} requests per endpoint\n`);
for (const p of paths) await run(p);
