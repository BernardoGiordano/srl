/** What a page may look for by name. The first part of each is a global. */
const NAMES = [
  'AbortController', 'Blob', 'BroadcastChannel', 'CSS.supports', 'CSSStyleSheet', 'CustomEvent', 'DOMException', 'DOMParser', 'DOMRect', 'DocumentFragment',
  'Event', 'EventSource', 'File', 'FileReader', 'FocusEvent', 'FormData', 'HTMLFormControlsCollection', 'HTMLSlotElement', 'HTMLPreElement', 'Headers', 'Image', 'Audio', 'Option',
  'IntersectionObserver', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'NodeList', 'Notification', 'Path2D', 'PointerEvent', 'PopStateEvent', 'Range', 'ResizeObserver',
  'ShadowRoot', 'SharedWorker', 'TextEncoder', 'WebSocket', 'WheelEvent', 'Worker', 'XMLHttpRequest', 'XMLSerializer',
  'alert', 'atob', 'caches', 'crypto.randomUUID', 'crypto.subtle', 'getComputedStyle', 'getSelection', 'indexedDB', 'localStorage', 'matchMedia', 'navigation', 'open',
  'queueMicrotask', 'requestAnimationFrame', 'requestIdleCallback', 'screen.width', 'structuredClone', 'trustedTypes', 'visualViewport',
  'document.createRange', 'document.createEvent', 'document.createAttribute', 'document.elementFromPoint', 'document.execCommand', 'document.fonts', 'document.forms', 'document.getElementsByClassName', 'document.implementation', 'document.scrollingElement', 'document.startViewTransition', 'document.styleSheets', 'document.visibilityState',
  'navigator.clipboard', 'navigator.cookieEnabled', 'navigator.geolocation', 'navigator.locks', 'navigator.maxTouchPoints', 'navigator.mediaDevices', 'navigator.platform', 'navigator.sendBeacon', 'navigator.serviceWorker', 'navigator.storage', 'navigator.userAgent',
  'Element.prototype.animate', 'Element.prototype.attachShadow', 'Element.prototype.checkVisibility', 'Element.prototype.getElementsByClassName', 'Element.prototype.requestFullscreen', 'Element.prototype.setHTMLUnsafe', 'Element.prototype.setPointerCapture', 'HTMLElement.prototype.attachInternals', 'HTMLFormElement.prototype.requestSubmit', 'HTMLInputElement.prototype.select', 'HTMLCanvasElement.prototype.getContext', 'HTMLMediaElement',
];

/** @param {string} name */
const typeOf = (name) => {
  try {
    return typeof name.split('.').reduce((value, part) => value[part], globalThis);
  } catch {
    return 'undefined';
  }
};

export const globals = Object.fromEntries(NAMES.map((name) => [name, () => typeOf(name)]));
