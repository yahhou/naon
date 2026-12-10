/**
 * Promise helpers introduced in ES2024. pdfjs-dist calls both while loading a
 * document — `Promise.withResolvers` in its message plumbing and
 * `Promise.try(action, data)` inside the MessageHandler, which relies on
 * `Promise.try` forwarding its rest arguments to the callback — so WebKit
 * builds that predate these features need these shims. Environments that ship
 * the real thing are untouched.
 */

type PromiseWithResolversShim = PromiseConstructor & {
  withResolvers: <T = unknown>() => {
    promise: Promise<T>;
    resolve: (value: T | PromiseLike<T>) => void;
    reject: (reason?: unknown) => void;
  };
  // Spec signature: Promise.try(callback, ...args) invokes callback(...args).
  try: <T>(callback: (...args: unknown[]) => T | PromiseLike<T>, ...args: unknown[]) => Promise<T>;
};

const PromiseShim = Promise as PromiseWithResolversShim;

if (typeof PromiseShim.withResolvers !== 'function') {
  PromiseShim.withResolvers = function <T = unknown>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

if (typeof PromiseShim.try !== 'function') {
  PromiseShim.try = function <T>(callback: (...args: unknown[]) => T | PromiseLike<T>, ...args: unknown[]) {
    return new Promise<T>((resolve, reject) => {
      try {
        resolve(Promise.resolve(callback(...args)));
      } catch (error) {
        reject(error);
      }
    });
  };
}
