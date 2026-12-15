const { EventEmitter } = require("events");

const bus = new EventEmitter();

// abhi in-process; baad me yahi function RabbitMQ/Kafka publish karega
const publish = (name, payload) => {
  bus.emit(name, payload);
};

module.exports = { bus, publish };