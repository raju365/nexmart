
const { createClient } = require("redis");

const redis = createClient({
  url: process.env.REDIS_URL,
  socket: {
    reconnectStrategy: (retries) => {
      if (retries > 5) {
        return new Error("Redis reconnect limit reached");
      }

      return Math.min(retries * 1000, 5000);
    },
  },
});

redis.on("error", (err) => {
  console.error("Redis error:", err.message);
});

redis.on("ready", () => {
  console.log("Redis connected successfully!");
});

redis.on("reconnecting", () => {
  console.log("Redis reconnecting...");
});

redis.connect().catch((err) => {
  console.error("Redis connection failed:", err.message);
});

module.exports = redis;
