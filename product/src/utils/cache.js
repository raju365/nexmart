const redis = require("../db/redis");

// Redis down ho to bhi API chalti rahe, isliye har call try/catch me
const get = async (key) => {
  try {
    const value = await redis.get(key);
    return value ? JSON.parse(value) : null;
  } catch (err) {
    console.error("Cache get error:", err.message);
    return null;
  }
};

const set = async (key, value, ttl = 60) => {
  try {
    await redis.set(key, JSON.stringify(value), { EX: ttl });
  } catch (err) {
    console.error("Cache set error:", err.message);
  }
};

const del = async (...keys) => {
  try {
    await redis.del(keys);
  } catch (err) {
    console.error("Cache del error:", err.message);
  }
};

module.exports = { get, set, del };