const { createClient } = require("redis");

const redis = createClient({
  url: process.env.REDIS_URL,
});

redis.on("error", (err) => {
  console.error("Redis error:", err.message);
});

redis.on("ready", () => {
  console.log("Redis connected successfully!");
});

redis.connect().catch((err) => {
  console.error("Redis connection failed:", err.message);
});

module.exports = redis;