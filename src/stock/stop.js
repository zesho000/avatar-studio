'use strict';
// The Stop of one fillStock call (30 Nov 2026: Stop pressed during stock waited up to 3 minutes). Every child process
// (ffmpeg, yt-dlp) and fetch started inside fillStock sees the job's signal through AsyncLocalStorage, so Stop ends
// them at once without a signal passed through every function.
//   withSignal(signal, fn)   run fn with this signal as the current one
//   current()                the current signal or null
//   fetchSignal(ms)          a fetch signal: the timeout and the current Stop
//   stopErr()                the error a stopped piece throws
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const current = () => (als.getStore() || {}).signal || null;
const withSignal = (signal, fn) => als.run({ signal }, fn);
const fetchSignal = ms => {
  const s = current();
  return s ? AbortSignal.any([AbortSignal.timeout(ms), s]) : AbortSignal.timeout(ms);
};
const stopErr = () => Object.assign(new Error('stopped'), { code: 'STOPPED', scope: 'run', stopped: true });
// a promise that rejects with stopErr() when the signal fires (never settles without a signal)
const whenStopped = signal => new Promise((resolve, reject) => {
  if (!signal) return;
  if (signal.aborted) return reject(stopErr());
  signal.addEventListener('abort', () => reject(stopErr()), { once: true });
});

module.exports = { current, withSignal, fetchSignal, stopErr, whenStopped };
