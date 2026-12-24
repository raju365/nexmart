const { subscribeToQueue } = require("./broker");
const sendEmail = require("../email");

module.exports = function () {
  subscribeToQueue("AUTH_NOTIFICATION.USER_CREATED", async (data) => {
    const emailHTMLTemplate = `
    <h1>Welcome to our service!</h1>
    <p>Dear ${data.fullName.firstName + " " + (data.fullName.lastName || "")},</p>
    <p>Thank you for registering with us. we're excited to have you on board!</p>
    <p>Best regards,</br> the Team </p>
    `;
    await sendEmail(
      data.email,
      "Welcome to Our Service",
      "Thank you for registering with us!",
      emailHTMLTemplate,
    );
  });
  subscribeToQueue("PRODUCT_NOTIFICATION.PRODUCT_CREATED", async (data) => {
    const emailHTMLTemplate = `
    <h1>New product Available!</h1>
    <p>Dear ${data.fullName.firstName + " " + (data.fullName.lastName || "")},is launched.</p>
    <p>Check it out and enjoy exclusive launch offers! </p>
    <p>Best regards,</br> the Team </p>
    `;
    await sendEmail(
      data.email,
      "New Product Launched",
      "Check out our latest product!",
      emailHTMLTemplate,
    );
  });
  subscribeToQueue("PAYMENT_NOTIFICATION.PAYMENT_INITIATED", async (data) => {
    const emailHTMLTemplate = `
    <h1>Payment Initiated</h1>
    <p>Dear ${data.fullName.firstName + " " + (data.fullName.lastName || "")},</p>
    <p>Your payment of ${data.currency} ${data.amount} for the order ID ${data.orderId} </p>
    <p>We will notify you once the payment is completed. </p>
    <p>Best regards,</br> the Team </p>
    `;
    await sendEmail(
      data.email,
      "Payment Initiated",
      "Your payment is being processed",
      emailHTMLTemplate,
    );
  });

  subscribeToQueue("PAYMENT_NOTIFICATION.PAYMENT_COMPLETED", async (data) => {
    const emailHTMLTemplate = `
    <h1>Payment Successful!</h1>
    <p>Dear ${data.fullName.firstName + " " + (data.fullName.lastName || "")},</p>
    <p>We have received your payment of ${data.currency} ${data.amount} for the order ID:${data.orderId},</p>
    <p>Thank you for your purchase!</p>
    <p>Best regards,</br> the Team </p>
    `;
    await sendEmail(
      data.email,
      "Payment Successful",
      "We have received your payment",
      emailHTMLTemplate,
    );
  });
  subscribeToQueue("PAYMENT_NOTIFICATION.PAYMENT_FAILED", async (data) => {
    const emailHTMLTemplate = `
    <h1>Payment Failed!</h1>
    <p>Dear ${data.fullName.firstName + " " + (data.fullName.lastName || "")},</p>
    <p>Unfortunately, your payment for the order ID:${data.orderId} has failed.</p>
    <p>Please try again or contact support if the issue persists</p>
    <p>Best regards,</br> the Team </p>
    `;
    await sendEmail(
      data.email,
      "Payment Failed",
      "Your payment could not be processed",
      emailHTMLTemplate,
    );
  });
};
