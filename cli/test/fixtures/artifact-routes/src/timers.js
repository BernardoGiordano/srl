/** A module that starts timers as it evaluates. One fails, and one reads the API. */
setTimeout(() => {
  throw new Error('a timer of the module failed');
}, 10);

export const warm = new Promise((resolve) => {
  setTimeout(() => {
    resolve(fetch('/api/warm').then((response) => response.text()));
  }, 60);
});
