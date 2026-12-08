const store = new Map();

const redis = {
  get: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
  set: jest.fn(async (k, v) => {
    store.set(k, String(v));
    return "OK";
  }),
  del: jest.fn(async (keys) => {
    let removed = 0;
    [].concat(keys).forEach((k) => {
      if (store.delete(k)) removed++;
    });
    return removed;
  }),
  __reset() {
    store.clear();
    Object.values(redis).forEach((fn) => fn.mockClear?.());
  },
};

module.exports = redis;