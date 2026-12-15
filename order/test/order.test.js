jest.setTimeout(30000);
const request = require("supertest");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { connect, disconnect } = require("./setup/db");

jest.mock("../src/services/cart.service", () => ({
  getCart: jest.fn(),
  clearCart: jest.fn(),
}));
jest.mock("../src/services/auth.service", () => ({
  getAddresses: jest.fn(),
}));
jest.mock("../src/services/product.service", () => ({
  reserveStock: jest.fn(),
  releaseStock: jest.fn(),
}));
jest.mock("../src/services/payment.service", () => ({
  refund: jest.fn(),
}));

process.env.JWT_SECRET = "test-secret-key";
process.env.INTERNAL_API_KEY = "test-internal-key";
process.env.TAX_RATE = "0.18";
process.env.SHIPPING_FEE = "49";
process.env.FREE_SHIPPING_ABOVE = "999";

const app = require("../src/app");
const Order = require("../src/models/order.model");
const cartService = require("../src/services/cart.service");
const authService = require("../src/services/auth.service");
const productService = require("../src/services/product.service");
const paymentService = require("../src/services/payment.service");
const { bus } = require("../src/events/events");

const BASE = "/api/orders";
const KEY = "test-internal-key";
const emitSpy = jest.spyOn(bus, "emit");

const newId = () => new mongoose.Types.ObjectId().toString();

const USER = newId();
const OTHER_USER = newId();
const SELLER = newId();
const OTHER_SELLER = newId();
const MOUSE = newId();
const SHIRT = newId();
const ADDRESS_ID = newId();
const SECOND_ADDRESS_ID = newId();

const tokenFor = (role = "user", id = USER) =>
  jwt.sign({ id, role, username: "test-user" }, process.env.JWT_SECRET, {
    expiresIn: "1d",
  });
const cookieFor = (role, id) => [`token=${tokenFor(role, id)}`];
const sellerCookie = () => cookieFor("seller", SELLER);

const address = {
  _id: ADDRESS_ID,
  name: "Test User",
  phone: "9876543210",
  line1: "12 MG Road",
  line2: "",
  city: "Bhopal",
  state: "Madhya Pradesh",
  pincode: "462001",
  isDefault: true,
};

const secondAddress = {
  _id: SECOND_ADDRESS_ID,
  name: "Test User",
  phone: "9876543210",
  line1: "5 Palasia",
  line2: "",
  city: "Indore",
  state: "Madhya Pradesh",
  pincode: "452001",
  isDefault: false,
};

const PRODUCTS = {
  [MOUSE]: {
    title: "Wireless Mouse",
    variantTitle: "Black",
    price: { amount: 799, currency: "INR" },
  },
  [SHIRT]: {
    title: "T-Shirt",
    variantTitle: "M",
    price: { amount: 500, currency: "INR" },
  },
};

const cartItem = (productId, variantSku, quantity, overrides = {}) => ({
  productId,
  variantSku,
  quantity,
  price: PRODUCTS[productId].price,
  lineTotal: PRODUCTS[productId].price.amount * quantity,
  available: true,
  ...overrides,
});

const defaultCart = () => ({
  message: "Cart fetched successfully",
  items: [cartItem(MOUSE, "MOUSE-BLK", 2)],
  totals: { INR: 1598 },
  itemCount: 2,
});

const reserveFrom = async (lines) =>
  lines.map((line) => ({
    ...line,
    variantTitle: PRODUCTS[line.productId].variantTitle,
    title: PRODUCTS[line.productId].title,
    image: "https://ik.imagekit.io/test/thumb.jpg",
    price: PRODUCTS[line.productId].price,
    seller: SELLER,
  }));

const httpError = (status, data = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });

const placeOrder = (body = { addressId: ADDRESS_ID }, cookie = cookieFor()) =>
  request(app).post(BASE).set("Cookie", cookie).send(body);

const snapshot = {
  name: address.name,
  phone: address.phone,
  line1: address.line1,
  line2: "",
  city: address.city,
  state: address.state,
  pincode: address.pincode,
};

const baseItem = (overrides = {}) => ({
  productId: MOUSE,
  variantSku: "MOUSE-BLK",
  variantTitle: "Black",
  title: "Wireless Mouse",
  image: null,
  quantity: 2,
  price: { amount: 799, currency: "INR" },
  lineTotal: 1598,
  seller: SELLER,
  ...overrides,
});

const seedOrder = (user = USER, overrides = {}) =>
  Order.create({
    user,
    items: [baseItem()],
    shippingAddress: snapshot,
    currency: "INR",
    pricing: { subtotal: 1598, shipping: 0, tax: 287.64, total: 1885.64 },
    status: "pending",
    timeline: [{ status: "pending", note: "Order placed" }],
    ...overrides,
  });

const setCreatedAt = (order, iso) =>
  Order.collection.updateOne(
    { _id: order._id },
    { $set: { createdAt: new Date(iso) } },
  );

const paidPayment = {
  status: "paid",
  paymentId: "pay_1",
  razorpayOrderId: "order_1",
  amount: 1885.64,
  paidAt: new Date(),
};

beforeAll(async () => {
  await connect();
  await Order.init();
});
afterAll(disconnect);

beforeEach(async () => {
  await Order.deleteMany({});
  emitSpy.mockClear();

  cartService.getCart.mockReset();
  cartService.clearCart.mockReset();
  authService.getAddresses.mockReset();
  productService.reserveStock.mockReset();
  productService.releaseStock.mockReset();
  paymentService.refund.mockReset();

  cartService.getCart.mockResolvedValue(defaultCart());
  cartService.clearCart.mockResolvedValue(undefined);
  authService.getAddresses.mockResolvedValue([address, secondAddress]);
  productService.reserveStock.mockImplementation(reserveFrom);
  productService.releaseStock.mockResolvedValue({ message: "Stock released" });
  paymentService.refund.mockResolvedValue({ message: "Refunded" });
});

describe("POST /api/orders", () => {
  it("creates a pending order with price, address and pricing snapshots", async () => {
    const res = await placeOrder();

    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Order placed successfully");
    expect(res.body.order).toMatchObject({
      user: USER,
      status: "pending",
      currency: "INR",
      pricing: { subtotal: 1598, shipping: 0, tax: 287.64, total: 1885.64 },
      payment: { status: "unpaid" },
      shippingAddress: {
        name: "Test User",
        phone: "9876543210",
        line1: "12 MG Road",
        city: "Bhopal",
        state: "Madhya Pradesh",
        pincode: "462001",
      },
    });
    expect(res.body.order.items[0]).toMatchObject({
      productId: MOUSE,
      variantSku: "MOUSE-BLK",
      variantTitle: "Black",
      title: "Wireless Mouse",
      quantity: 2,
      price: { amount: 799, currency: "INR" },
      lineTotal: 1598,
      seller: SELLER,
    });
    expect(res.body.order.timeline).toHaveLength(1);
    expect(res.body.order.timeline[0]).toMatchObject({
      status: "pending",
      note: "Order placed",
    });
    expect(res.body.order.shippingAddress.isDefault).toBeUndefined();

    expect(await Order.countDocuments()).toBe(1);
  });

  it("charges shipping when the subtotal is below the free shipping limit", async () => {
    cartService.getCart.mockResolvedValue({
      items: [cartItem(MOUSE, "MOUSE-BLK", 1)],
      totals: { INR: 799 },
    });

    const res = await placeOrder();

    expect(res.status).toBe(201);
    expect(res.body.order.pricing).toEqual({
      subtotal: 799,
      shipping: 49,
      tax: 143.82,
      total: 991.82,
    });
  });

  it("creates an order without an address when addressId is not sent", async () => {
    const res = await placeOrder({});

    expect(res.status).toBe(201);
    expect(res.body.order.shippingAddress).toBeUndefined();
    expect(authService.getAddresses).not.toHaveBeenCalled();
  });

  it("reserves stock for the cart lines and clears the cart", async () => {
    const token = tokenFor();
    await request(app)
      .post(BASE)
      .set("Cookie", [`token=${token}`])
      .send({ addressId: ADDRESS_ID });

    expect(productService.reserveStock).toHaveBeenCalledWith([
      { productId: MOUSE, variantSku: "MOUSE-BLK", quantity: 2 },
    ]);
    expect(cartService.clearCart).toHaveBeenCalledWith(token);
    expect(productService.releaseStock).not.toHaveBeenCalled();
  });

  it("forwards the user's token to the cart and auth services", async () => {
    const token = tokenFor();
    await request(app)
      .post(BASE)
      .set("Cookie", [`token=${token}`])
      .send({ addressId: ADDRESS_ID });

    expect(cartService.getCart).toHaveBeenCalledWith(token);
    expect(authService.getAddresses).toHaveBeenCalledWith(token);
  });

  it("emits order.created", async () => {
    const res = await placeOrder();

    expect(emitSpy).toHaveBeenCalledWith(
      "order.created",
      expect.objectContaining({
        orderId: res.body.order._id,
        user: USER,
        total: 1885.64,
        currency: "INR",
      }),
    );
  });

  it("uses the price from the product service, not the cart", async () => {
    productService.reserveStock.mockImplementation(async (lines) =>
      (await reserveFrom(lines)).map((item) => ({
        ...item,
        price: { amount: 750, currency: "INR" },
      })),
    );

    const res = await placeOrder();

    expect(res.status).toBe(201);
    expect(res.body.order.items[0].price.amount).toBe(750);
    expect(res.body.order.pricing).toEqual({
      subtotal: 1500,
      shipping: 0,
      tax: 270,
      total: 1770,
    });
  });

  it("totals several lines", async () => {
    cartService.getCart.mockResolvedValue({
      items: [cartItem(MOUSE, "MOUSE-BLK", 2), cartItem(SHIRT, "SHIRT-M", 1)],
      totals: { INR: 2098 },
      itemCount: 3,
    });

    const res = await placeOrder();

    expect(res.status).toBe(201);
    expect(res.body.order.items).toHaveLength(2);
    expect(res.body.order.pricing).toEqual({
      subtotal: 2098,
      shipping: 0,
      tax: 377.64,
      total: 2475.64,
    });
  });

  it("rejects an empty cart", async () => {
    cartService.getCart.mockResolvedValue({ items: [], totals: {} });

    const res = await placeOrder();

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Cart is empty");
    expect(productService.reserveStock).not.toHaveBeenCalled();
  });

  it("rejects a cart with an unavailable item without reserving stock", async () => {
    cartService.getCart.mockResolvedValue({
      items: [
        cartItem(MOUSE, "MOUSE-BLK", 2, {
          available: false,
          reason: "insufficient_stock",
        }),
      ],
      totals: {},
    });

    const res = await placeOrder();

    expect(res.status).toBe(400);
    expect(res.body.items[0]).toMatchObject({
      productId: MOUSE,
      reason: "insufficient_stock",
    });
    expect(productService.reserveStock).not.toHaveBeenCalled();
    expect(await Order.countDocuments()).toBe(0);
  });

  it("rejects a cart with items in different currencies", async () => {
    cartService.getCart.mockResolvedValue({
      items: [cartItem(MOUSE, "MOUSE-BLK", 1), cartItem(SHIRT, "SHIRT-M", 1)],
      totals: { INR: 799, USD: 20 },
    });

    const res = await placeOrder();

    expect(res.status).toBe(400);
    expect(productService.reserveStock).not.toHaveBeenCalled();
  });

  it("rejects an invalid addressId", async () => {
    const res = await placeOrder({ addressId: "not-an-id" });

    expect(res.status).toBe(400);
    expect(cartService.getCart).not.toHaveBeenCalled();
  });

  it("returns 404 for an address that is not in the user's list", async () => {
    const res = await placeOrder({ addressId: newId() });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Address not found");
    expect(productService.reserveStock).not.toHaveBeenCalled();
  });

  it("returns 502 when the cart service is down", async () => {
    cartService.getCart.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await placeOrder();

    expect(res.status).toBe(502);
    expect(res.body.message).toBe("Cart service is unavailable");
  });

  it("returns 502 when the auth service is down", async () => {
    authService.getAddresses.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await placeOrder();

    expect(res.status).toBe(502);
    expect(res.body.message).toBe("Auth service is unavailable");
    expect(productService.reserveStock).not.toHaveBeenCalled();
  });

  it("returns 409 and creates no order when stock is not enough", async () => {
    productService.reserveStock.mockRejectedValue(
      httpError(409, {
        message: "Insufficient stock",
        productId: MOUSE,
        variantSku: "MOUSE-BLK",
        available: 1,
      }),
    );

    const res = await placeOrder();

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      message: "Insufficient stock",
      productId: MOUSE,
      variantSku: "MOUSE-BLK",
      available: 1,
    });
    expect(await Order.countDocuments()).toBe(0);
    expect(cartService.clearCart).not.toHaveBeenCalled();
  });

  it("returns 400 when a product is no longer available", async () => {
    productService.reserveStock.mockRejectedValue(
      httpError(404, { message: "Product not found", productId: MOUSE }),
    );

    const res = await placeOrder();

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("One or more items are no longer available");
    expect(await Order.countDocuments()).toBe(0);
  });

  it("returns 502 when the product service is down", async () => {
    productService.reserveStock.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await placeOrder();

    expect(res.status).toBe(502);
    expect(res.body.message).toBe("Product service is unavailable");
    expect(await Order.countDocuments()).toBe(0);
  });

  it("releases the stock and returns 500 when saving the order fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const createSpy = jest
      .spyOn(Order, "create")
      .mockRejectedValueOnce(new Error("db down"));

    const res = await placeOrder();

    expect(res.status).toBe(500);
    expect(productService.releaseStock).toHaveBeenCalledWith(
      [{ productId: MOUSE, variantSku: "MOUSE-BLK", quantity: 2 }],
      expect.any(String),
    );
    expect(cartService.clearCart).not.toHaveBeenCalled();

    createSpy.mockRestore();
    console.error.mockRestore();
  });

  it("releases the stock when the reserved prices are in different currencies", async () => {
    cartService.getCart.mockResolvedValue({
      items: [cartItem(MOUSE, "MOUSE-BLK", 1), cartItem(SHIRT, "SHIRT-M", 1)],
      totals: { INR: 1299 },
    });
    productService.reserveStock.mockImplementation(async (lines) =>
      (await reserveFrom(lines)).map((item, index) =>
        index === 1
          ? { ...item, price: { amount: 20, currency: "USD" } }
          : item,
      ),
    );

    const res = await placeOrder();

    expect(res.status).toBe(400);
    expect(productService.releaseStock).toHaveBeenCalledTimes(1);
    expect(await Order.countDocuments()).toBe(0);
  });

  it("still returns 201 when clearing the cart fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    cartService.clearCart.mockRejectedValue(new Error("cart down"));

    const res = await placeOrder();

    expect(res.status).toBe(201);
    expect(await Order.countDocuments()).toBe(1);
    expect(productService.releaseStock).not.toHaveBeenCalled();

    console.error.mockRestore();
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).post(BASE).send({ addressId: ADDRESS_ID });

    expect(res.status).toBe(401);
    expect(cartService.getCart).not.toHaveBeenCalled();
  });

  it("forbids a seller", async () => {
    const res = await placeOrder(
      { addressId: ADDRESS_ID },
      cookieFor("seller"),
    );

    expect(res.status).toBe(403);
    expect(cartService.getCart).not.toHaveBeenCalled();
  });
});

describe("GET /api/orders/me", () => {
  it("returns only the user's orders, newest first", async () => {
    await seedOrder(USER, {
      pricing: { subtotal: 100, shipping: 49, tax: 18, total: 167 },
    });
    await seedOrder(OTHER_USER);
    await seedOrder(USER, {
      pricing: { subtotal: 200, shipping: 49, tax: 36, total: 285 },
    });

    const res = await request(app).get(`${BASE}/me`).set("Cookie", cookieFor());

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.orders.map((o) => o.pricing.total)).toEqual([285, 167]);
  });

  it("paginates results", async () => {
    for (let i = 0; i < 5; i++) await seedOrder(USER);

    const res = await request(app)
      .get(`${BASE}/me?page=2&limit=2`)
      .set("Cookie", cookieFor());

    expect(res.body.orders).toHaveLength(2);
    expect(res.body).toMatchObject({
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
  });

  it("filters by status", async () => {
    await seedOrder(USER, { status: "pending" });
    await seedOrder(USER, { status: "cancelled" });

    const res = await request(app)
      .get(`${BASE}/me?status=cancelled`)
      .set("Cookie", cookieFor());

    expect(res.body.orders).toHaveLength(1);
    expect(res.body.orders[0].status).toBe("cancelled");
  });

  it("rejects an invalid limit or status", async () => {
    const limit = await request(app)
      .get(`${BASE}/me?limit=1000`)
      .set("Cookie", cookieFor());
    const status = await request(app)
      .get(`${BASE}/me?status=weird`)
      .set("Cookie", cookieFor());

    expect(limit.status).toBe(400);
    expect(status.status).toBe(400);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get(`${BASE}/me`);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/orders/:id", () => {
  it("returns the user's own order with timeline and payment summary", async () => {
    const order = await seedOrder(USER, {
      status: "paid",
      payment: paidPayment,
      timeline: [
        { status: "pending", note: "Order placed" },
        { status: "paid", note: "Payment received" },
      ],
    });

    const res = await request(app)
      .get(`${BASE}/${order._id}`)
      .set("Cookie", cookieFor());

    expect(res.status).toBe(200);
    expect(res.body.order._id).toBe(order._id.toString());
    expect(res.body.order.items[0].title).toBe("Wireless Mouse");
    expect(res.body.order.timeline.map((t) => t.status)).toEqual([
      "pending",
      "paid",
    ]);
    expect(res.body.order.payment).toMatchObject({
      status: "paid",
      paymentId: "pay_1",
      amount: 1885.64,
    });
  });

  it("returns 404 for another user's order", async () => {
    const order = await seedOrder(OTHER_USER);

    const res = await request(app)
      .get(`${BASE}/${order._id}`)
      .set("Cookie", cookieFor());

    expect(res.status).toBe(404);
  });

  it("returns 404 for an order that does not exist", async () => {
    const res = await request(app)
      .get(`${BASE}/${newId()}`)
      .set("Cookie", cookieFor());

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Order not found");
  });

  it("returns 400 for an invalid id", async () => {
    const res = await request(app)
      .get(`${BASE}/not-an-id`)
      .set("Cookie", cookieFor());

    expect(res.status).toBe(400);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get(`${BASE}/${newId()}`);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/orders/seller", () => {
  it("returns only the seller's own items with a seller subtotal", async () => {
    await seedOrder(USER, {
      items: [
        baseItem(),
        baseItem({
          productId: SHIRT,
          variantSku: "SHIRT-M",
          title: "T-Shirt",
          quantity: 1,
          price: { amount: 500, currency: "INR" },
          lineTotal: 500,
          seller: OTHER_SELLER,
        }),
      ],
    });

    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", sellerCookie());

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);

    const order = res.body.orders[0];
    expect(order.items).toHaveLength(1);
    expect(order.items[0].title).toBe("Wireless Mouse");
    expect(order.sellerSubtotal).toBe(1598);
    expect(order.shippingAddress.city).toBe("Bhopal");
    expect(order.user).toBeUndefined();
  });

  it("leaves out orders that have none of the seller's items", async () => {
    await seedOrder(USER);
    await seedOrder(USER, { items: [baseItem({ seller: OTHER_SELLER })] });

    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", sellerCookie());

    expect(res.body.total).toBe(1);
  });

  it("filters by status", async () => {
    await seedOrder(USER, { status: "pending" });
    await seedOrder(USER, { status: "paid", payment: paidPayment });

    const res = await request(app)
      .get(`${BASE}/seller?status=paid`)
      .set("Cookie", sellerCookie());

    expect(res.body.orders).toHaveLength(1);
    expect(res.body.orders[0].status).toBe("paid");
    expect(res.body.orders[0].paymentStatus).toBe("paid");
  });

  it("filters by date range, including the whole 'to' day", async () => {
    const early = await seedOrder(USER);
    const middle = await seedOrder(USER);
    const late = await seedOrder(USER);
    await setCreatedAt(early, "2026-12-01T10:00:00Z");
    await setCreatedAt(middle, "2026-12-10T10:00:00Z");
    await setCreatedAt(late, "2026-12-20T10:00:00Z");

    const range = await request(app)
      .get(`${BASE}/seller?from=2026-12-05&to=2026-12-15`)
      .set("Cookie", sellerCookie());
    const oneDay = await request(app)
      .get(`${BASE}/seller?from=2026-12-10&to=2026-12-10`)
      .set("Cookie", sellerCookie());

    expect(range.body.orders.map((o) => o._id)).toEqual([
      middle._id.toString(),
    ]);
    expect(oneDay.body.orders.map((o) => o._id)).toEqual([
      middle._id.toString(),
    ]);
  });

  it("paginates results", async () => {
    for (let i = 0; i < 5; i++) await seedOrder(USER);

    const res = await request(app)
      .get(`${BASE}/seller?page=2&limit=2`)
      .set("Cookie", sellerCookie());

    expect(res.body.orders).toHaveLength(2);
    expect(res.body).toMatchObject({
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
  });

  it("rejects an invalid query", async () => {
    for (const q of ["from=not-a-date", "limit=1000", "status=weird"]) {
      const res = await request(app)
        .get(`${BASE}/seller?${q}`)
        .set("Cookie", sellerCookie());
      expect(res.status).toBe(400);
    }
  });

  it("forbids a normal user", async () => {
    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookieFor());

    expect(res.status).toBe(403);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get(`${BASE}/seller`);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/orders/:id/address", () => {
  const setAddress = (id, body, cookie = cookieFor()) =>
    request(app).post(`${BASE}/${id}/address`).set("Cookie", cookie).send(body);

  it("attaches an address to an order that has none", async () => {
    const order = await seedOrder(USER, { shippingAddress: undefined });

    const res = await setAddress(order._id, { addressId: ADDRESS_ID });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Delivery address updated");
    expect(res.body.order.shippingAddress).toMatchObject({
      line1: "12 MG Road",
      city: "Bhopal",
      pincode: "462001",
    });
    expect(res.body.order.timeline.at(-1).status).toBe("address_updated");
  });

  it("replaces an existing address", async () => {
    const order = await seedOrder(USER);

    const res = await setAddress(order._id, { addressId: SECOND_ADDRESS_ID });

    expect(res.status).toBe(200);
    expect(res.body.order.shippingAddress).toMatchObject({
      line1: "5 Palasia",
      city: "Indore",
    });
    const saved = await Order.findById(order._id);
    expect(saved.shippingAddress.city).toBe("Indore");
  });

  it("returns 409 once the order is paid", async () => {
    const order = await seedOrder(USER, {
      status: "paid",
      payment: paidPayment,
    });

    const res = await setAddress(order._id, { addressId: SECOND_ADDRESS_ID });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Address can only be changed before payment");
    expect((await Order.findById(order._id)).shippingAddress.city).toBe(
      "Bhopal",
    );
  });

  it("returns 404 for an address that is not in the user's list", async () => {
    const order = await seedOrder(USER);

    const res = await setAddress(order._id, { addressId: newId() });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Address not found");
  });

  it("returns 404 for another user's order or a missing order", async () => {
    const order = await seedOrder(OTHER_USER);

    const other = await setAddress(order._id, { addressId: ADDRESS_ID });
    const missing = await setAddress(newId(), { addressId: ADDRESS_ID });

    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(authService.getAddresses).not.toHaveBeenCalled();
  });

  it("rejects an invalid order id or addressId", async () => {
    const order = await seedOrder(USER);

    const badOrder = await setAddress("not-an-id", { addressId: ADDRESS_ID });
    const badAddress = await setAddress(order._id, { addressId: "bad" });
    const noAddress = await setAddress(order._id, {});

    expect(badOrder.status).toBe(400);
    expect(badAddress.status).toBe(400);
    expect(noAddress.status).toBe(400);
  });

  it("returns 502 when the auth service is down", async () => {
    authService.getAddresses.mockRejectedValue(new Error("ECONNREFUSED"));
    const order = await seedOrder(USER);

    const res = await setAddress(order._id, { addressId: ADDRESS_ID });

    expect(res.status).toBe(502);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .post(`${BASE}/${newId()}/address`)
      .send({ addressId: ADDRESS_ID });

    expect(res.status).toBe(401);
  });
});

describe("POST /api/orders/:id/cancel", () => {
  const cancel = (id, cookie = cookieFor()) =>
    request(app).post(`${BASE}/${id}/cancel`).set("Cookie", cookie);

  it("cancels a pending order and releases its stock without a refund", async () => {
    const order = await seedOrder(USER);

    const res = await cancel(order._id);

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Order cancelled");
    expect(res.body.order.status).toBe("cancelled");
    expect(res.body.order.cancelledAt).toBeDefined();
    expect(res.body.order.stockReleased).toBe(true);
    expect(res.body.order.payment.status).toBe("unpaid");
    expect(res.body.order.timeline.at(-1).status).toBe("cancelled");
    expect(productService.releaseStock).toHaveBeenCalledWith(
      [{ productId: MOUSE, variantSku: "MOUSE-BLK", quantity: 2 }],
      order._id.toString(),
    );
    expect(paymentService.refund).not.toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith(
      "order.cancelled",
      expect.objectContaining({
        orderId: order._id.toString(),
        refunded: false,
      }),
    );
  });

  it("cancels a paid order, refunds it and releases its stock", async () => {
    const order = await seedOrder(USER, {
      status: "paid",
      payment: paidPayment,
    });

    const res = await cancel(order._id);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("cancelled");
    expect(res.body.order.payment.status).toBe("refunded");
    expect(res.body.order.payment.refundedAt).toBeDefined();
    expect(res.body.order.timeline.at(-1).status).toBe("refunded");
    expect(paymentService.refund).toHaveBeenCalledWith(order._id.toString());
    expect(productService.releaseStock).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledWith(
      "order.cancelled",
      expect.objectContaining({ refunded: true }),
    );
  });

  it("keeps the order cancelled and marks the refund pending when the refund fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    paymentService.refund.mockRejectedValue(new Error("razorpay down"));
    const order = await seedOrder(USER, {
      status: "paid",
      payment: paidPayment,
    });

    const res = await cancel(order._id);

    expect(res.status).toBe(200);
    expect(res.body.message).toBe(
      "Order cancelled. Refund will be processed shortly",
    );
    expect(res.body.order.status).toBe("cancelled");
    expect(res.body.order.payment.status).toBe("refund_pending");
    expect(productService.releaseStock).toHaveBeenCalledTimes(1);

    console.error.mockRestore();
  });

  it("returns 409 when the order is already cancelled and releases nothing", async () => {
    const order = await seedOrder(USER);

    await cancel(order._id);
    productService.releaseStock.mockClear();
    const again = await cancel(order._id);

    expect(again.status).toBe(409);
    expect(again.body.message).toBe(
      "Only pending or paid orders can be cancelled",
    );
    expect(productService.releaseStock).not.toHaveBeenCalled();
  });

  it("returns 409 for an order that is already shipped", async () => {
    const order = await seedOrder(USER, {
      status: "shipped",
      payment: paidPayment,
    });

    const res = await cancel(order._id);

    expect(res.status).toBe(409);
    expect(paymentService.refund).not.toHaveBeenCalled();
    expect((await Order.findById(order._id)).status).toBe("shipped");
  });

  it("returns 404 for another user's order", async () => {
    const order = await seedOrder(OTHER_USER);

    const res = await cancel(order._id);

    expect(res.status).toBe(404);
    expect((await Order.findById(order._id)).status).toBe("pending");
  });

  it("returns 404 for an order that does not exist", async () => {
    const res = await cancel(newId());
    expect(res.status).toBe(404);
  });

  it("returns 400 for an invalid id", async () => {
    const res = await cancel("not-an-id");
    expect(res.status).toBe(400);
  });

  it("still cancels when the stock release fails, and marks it for follow-up", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    productService.releaseStock.mockRejectedValue(new Error("product down"));
    const order = await seedOrder(USER);

    const res = await cancel(order._id);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("cancelled");
    expect(res.body.order.stockReleased).toBe(false);
    expect((await Order.findById(order._id)).stockReleased).toBe(false);

    console.error.mockRestore();
  });

  it("lets only one of two parallel cancels win and releases stock once", async () => {
    const order = await seedOrder(USER);

    const [first, second] = await Promise.all([
      cancel(order._id),
      cancel(order._id),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(productService.releaseStock).toHaveBeenCalledTimes(1);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).post(`${BASE}/${newId()}/cancel`);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/orders/internal/:id", () => {
  const getInternal = (id, key = KEY) => {
    const req = request(app).get(`${BASE}/internal/${id}`);
    if (key) req.set("x-internal-key", key);
    return req;
  };

  it("returns the order summary for the payment service", async () => {
    const order = await seedOrder(USER);

    const res = await getInternal(order._id);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      _id: order._id.toString(),
      user: USER,
      status: "pending",
      currency: "INR",
      hasAddress: true,
      pricing: { total: 1885.64 },
      payment: { status: "unpaid" },
    });
  });

  it("returns 404 for a missing order and 400 for an invalid id", async () => {
    const missing = await getInternal(newId());
    const invalid = await getInternal("not-an-id");

    expect(missing.status).toBe(404);
    expect(invalid.status).toBe(400);
  });

  it("rejects a missing or wrong internal key, and a user token", async () => {
    const order = await seedOrder(USER);

    const none = await getInternal(order._id, null);
    const wrong = await getInternal(order._id, "wrong-key");
    const userToken = await request(app)
      .get(`${BASE}/internal/${order._id}`)
      .set("Cookie", cookieFor());

    expect(none.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(userToken.status).toBe(401);
  });
});

describe("POST /api/orders/internal/:id/paid", () => {
  const paidBody = {
    paymentId: "pay_1",
    razorpayOrderId: "order_1",
    amount: 1885.64,
  };

  const markPaid = (id, body = paidBody, key = KEY) => {
    const req = request(app).post(`${BASE}/internal/${id}/paid`);
    if (key) req.set("x-internal-key", key);
    return req.send(body);
  };

  it("marks a pending order as paid and emits order.paid", async () => {
    const order = await seedOrder(USER);

    const res = await markPaid(order._id);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("paid");
    expect(res.body.order.payment).toMatchObject({
      status: "paid",
      paymentId: "pay_1",
      razorpayOrderId: "order_1",
      amount: 1885.64,
    });
    expect(res.body.order.payment.paidAt).toBeDefined();
    expect(res.body.order.timeline.at(-1)).toMatchObject({
      status: "paid",
      note: "Payment received",
    });
    expect(emitSpy).toHaveBeenCalledWith(
      "order.paid",
      expect.objectContaining({
        orderId: order._id.toString(),
        user: USER,
        paymentId: "pay_1",
      }),
    );
  });

  it("is idempotent when the same payment is reported again", async () => {
    const order = await seedOrder(USER);

    await markPaid(order._id);
    emitSpy.mockClear();
    const again = await markPaid(order._id);

    expect(again.status).toBe(200);
    expect(again.body.message).toBe("Payment already recorded");
    expect(again.body.order.timeline).toHaveLength(2);
    expect(emitSpy).not.toHaveBeenCalledWith("order.paid", expect.anything());
  });

  it("returns 409 for a cancelled order", async () => {
    const order = await seedOrder(USER, { status: "cancelled" });

    const res = await markPaid(order._id);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      message: "Order cannot be marked as paid",
      status: "cancelled",
    });
    expect((await Order.findById(order._id)).status).toBe("cancelled");
  });

  it("returns 409 when the order was paid with a different payment", async () => {
    const order = await seedOrder(USER);

    await markPaid(order._id);
    const res = await markPaid(order._id, { ...paidBody, paymentId: "pay_2" });

    expect(res.status).toBe(409);
    expect((await Order.findById(order._id)).payment.paymentId).toBe("pay_1");
  });

  it("returns 404 for a missing order", async () => {
    const res = await markPaid(newId());
    expect(res.status).toBe(404);
  });

  it("rejects an invalid body", async () => {
    const order = await seedOrder(USER);
    const bodies = [
      {},
      { razorpayOrderId: "order_1" },
      { paymentId: "pay_1" },
      { ...paidBody, amount: -5 },
    ];

    for (const body of bodies) {
      const res = await markPaid(order._id, body);
      expect(res.status).toBe(400);
    }
    expect((await Order.findById(order._id)).status).toBe("pending");
  });

  it("rejects a missing or wrong internal key, and a user token", async () => {
    const order = await seedOrder(USER);

    const none = await markPaid(order._id, paidBody, null);
    const wrong = await markPaid(order._id, paidBody, "wrong-key");
    const userToken = await request(app)
      .post(`${BASE}/internal/${order._id}/paid`)
      .set("Cookie", cookieFor())
      .send(paidBody);

    expect(none.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(userToken.status).toBe(401);
    expect((await Order.findById(order._id)).status).toBe("pending");
  });
});
