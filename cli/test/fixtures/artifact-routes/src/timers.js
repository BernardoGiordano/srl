/** A module that starts timers as it evaluates. One of them fails. */
setTimeout(() => {
  throw new Error('a timer of the module failed');
}, 10);

export const warm = new Promise((resolve) => {
  setTimeout(resolve, 60, 'warm');
});
