const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const os = require("os");
let mongoServer;

const connect = async () => {
  try {
    console.log("Starting MongoDB Memory Server...");

    mongoServer = await MongoMemoryServer.create();

    console.log("MongoDB Memory Server started!");

    const uri = mongoServer.getUri();

    console.log("Connecting Mongoose...");

    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
      runtimeAdapters: {
        os: os,
      },
    });

    console.log("MongoDB Connected Successfully!");
  } catch (error) {
    console.error("MongoDB Test Connection Error:", error);
    throw error;
  }
};

const disconnect = async () => {
  try {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.connection.close();
    }

    if (mongoServer) {
      await mongoServer.stop();
      mongoServer = null;
    }
  } catch (error) {
    console.error("MongoDB Disconnect Error:", error);
    throw error;
  }
};

module.exports = {
  connect,
  disconnect,
};
