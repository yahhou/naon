/**
 * Minimal polyfill for the Iterator helpers proposal (ES2025).
 *
 * pdfjs-dist v6 touches the `Iterator` global while it is loading, which throws
 * a ReferenceError on WebKit builds that predate Safari 18 — including the
 * WebKit shipped with macOS 14. Without this shim the whole app bundle fails
 * to evaluate on those systems. The shim provides just enough of the proposal
 * for such libraries to load and run; environments that ship the real thing
 * are left untouched.
 */

type IterRecord = { next(): IteratorResult<unknown, unknown> };

function normalizeLimit(limit: unknown): number {
  const value = Number(limit);
  if (Number.isNaN(value)) throw new TypeError('The limit is NaN');
  if (value === Infinity) return Infinity;
  return value < 0 ? 0 : Math.trunc(value);
}

function installIteratorPolyfill(): void {
  const global = globalThis as unknown as Record<string, unknown>;
  if (typeof global.Iterator === 'function') return;

  const proto: Record<PropertyKey, unknown> = {};

  function unwrap(result: unknown): IteratorResult<unknown, unknown> {
    if (result === null || (typeof result !== 'object' && typeof result !== 'function')) {
      throw new TypeError('Iterator result is not an object');
    }
    return result as IteratorResult<unknown, unknown>;
  }

  function recordFor(source: unknown): IterRecord {
    if (source === null || source === undefined) {
      throw new TypeError('Cannot convert undefined or null to object');
    }
    const object = Object(source) as Record<PropertyKey, unknown>;
    const method = object[Symbol.iterator];
    if (typeof method === 'function') {
      const iterator = (method as () => unknown).call(object);
      if (iterator === null || (typeof iterator !== 'object' && typeof iterator !== 'function')) {
        throw new TypeError('Result of the Symbol.iterator method is not an object');
      }
      const next = (iterator as { next?: unknown }).next;
      if (typeof next !== 'function') throw new TypeError('The iterator does not provide a next method');
      const bound = next.bind(iterator);
      return { next: () => unwrap(bound()) };
    }
    if (typeof object.next === 'function') {
      const bound = object.next.bind(object);
      return { next: () => unwrap(bound()) };
    }
    throw new TypeError('Value is not an iterator');
  }

  function makeIterator(next: () => IteratorResult<unknown, unknown>): Record<PropertyKey, unknown> {
    const iterator = Object.create(proto) as { next?: () => IteratorResult<unknown, unknown> };
    iterator.next = next;
    return iterator as Record<PropertyKey, unknown>;
  }

  proto[Symbol.iterator] = function (this: unknown) {
    return this;
  };

  proto.map = function (this: unknown, mapper: (value: unknown, index: undefined) => unknown) {
    if (typeof mapper !== 'function') throw new TypeError('mapper is not a function');
    const record = recordFor(this);
    return makeIterator(() => {
      const result = record.next();
      return result.done ? result : { done: false, value: mapper(result.value, undefined) };
    });
  };

  proto.filter = function (this: unknown, predicate: (value: unknown, index: undefined) => unknown) {
    if (typeof predicate !== 'function') throw new TypeError('predicate is not a function');
    const record = recordFor(this);
    return makeIterator(() => {
      for (;;) {
        const result = record.next();
        if (result.done) return result;
        if (predicate(result.value, undefined)) return { done: false, value: result.value };
      }
    });
  };

  proto.take = function (this: unknown, limit: unknown) {
    let remaining = normalizeLimit(limit);
    const record = recordFor(this);
    return makeIterator(() => {
      if (remaining <= 0) return { done: true, value: undefined };
      remaining -= 1;
      return record.next();
    });
  };

  proto.drop = function (this: unknown, relativeLimit: unknown) {
    let toDrop = normalizeLimit(relativeLimit);
    const record = recordFor(this);
    return makeIterator(() => {
      for (;;) {
        const result = record.next();
        if (result.done) return result;
        if (toDrop <= 0) return { done: false, value: result.value };
        toDrop -= 1;
      }
    });
  };

  proto.flatMap = function (this: unknown, mapper: (value: unknown, index: undefined) => unknown) {
    if (typeof mapper !== 'function') throw new TypeError('mapper is not a function');
    const record = recordFor(this);
    let inner: IterRecord | null = null;
    return makeIterator(() => {
      for (;;) {
        if (inner) {
          const innerResult = inner.next();
          if (!innerResult.done) return innerResult;
          inner = null;
        }
        const outerResult = record.next();
        if (outerResult.done) return outerResult;
        inner = recordFor(mapper(outerResult.value, undefined));
      }
    });
  };

  proto.reduce = function (
    this: unknown,
    reducer: (accumulator: unknown, value: unknown, index: undefined) => unknown,
    ...initial: unknown[]
  ) {
    if (typeof reducer !== 'function') throw new TypeError('reducer is not a function');
    const record = recordFor(this);
    let hasAccumulator = initial.length > 0;
    let accumulator: unknown = initial[0];
    for (;;) {
      const result = record.next();
      if (result.done) {
        if (!hasAccumulator) throw new TypeError('Reduce of empty iterator with no initial value');
        return accumulator;
      }
      accumulator = reducer(accumulator, result.value, undefined);
      hasAccumulator = true;
    }
  };

  proto.toArray = function (this: unknown) {
    const record = recordFor(this);
    const values: unknown[] = [];
    for (;;) {
      const result = record.next();
      if (result.done) return values;
      values.push(result.value);
    }
  };

  proto.forEach = function (this: unknown, callback: (value: unknown, index: undefined) => void) {
    if (typeof callback !== 'function') throw new TypeError('callback is not a function');
    const record = recordFor(this);
    for (;;) {
      const result = record.next();
      if (result.done) return;
      callback(result.value, undefined);
    }
  };

  proto.some = function (this: unknown, predicate: (value: unknown, index: undefined) => unknown) {
    if (typeof predicate !== 'function') throw new TypeError('predicate is not a function');
    const record = recordFor(this);
    for (;;) {
      const result = record.next();
      if (result.done) return false;
      if (predicate(result.value, undefined)) return true;
    }
  };

  proto.every = function (this: unknown, predicate: (value: unknown, index: undefined) => unknown) {
    if (typeof predicate !== 'function') throw new TypeError('predicate is not a function');
    const record = recordFor(this);
    for (;;) {
      const result = record.next();
      if (result.done) return true;
      if (!predicate(result.value, undefined)) return false;
    }
  };

  proto.find = function (this: unknown, predicate: (value: unknown, index: undefined) => unknown) {
    if (typeof predicate !== 'function') throw new TypeError('predicate is not a function');
    const record = recordFor(this);
    for (;;) {
      const result = record.next();
      if (result.done) return undefined;
      if (predicate(result.value, undefined)) return result.value;
    }
  };

  function IteratorShim(this: unknown, nextMethod: unknown) {
    if (!(this instanceof IteratorShim)) {
      throw new TypeError('Constructor Iterator requires "new"');
    }
    if (typeof nextMethod !== 'function') {
      throw new TypeError('Iterator constructor requires a next method');
    }
    const self = this as Record<PropertyKey, unknown>;
    self.next = () => unwrap(nextMethod.call(self));
  }
  IteratorShim.prototype = proto;
  proto.constructor = IteratorShim;

  const shim = IteratorShim as unknown as {
    prototype: Record<PropertyKey, unknown>;
    from: (source: unknown) => Record<PropertyKey, unknown>;
    fromAsync: (source: unknown) => AsyncGenerator<unknown, void, unknown>;
  };
  shim.from = (source: unknown) => {
    const record = recordFor(source);
    return makeIterator(record.next);
  };
  shim.fromAsync = async function* (source: unknown) {
    const record = recordFor(source);
    for (;;) {
      const result = record.next();
      if (result.done) return;
      yield result.value;
    }
  };

  global.Iterator = IteratorShim;
}

installIteratorPolyfill();
