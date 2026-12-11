const request = require("supertest");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { connect, disconnect } = require("./setup/db");

jest.mock("../src/services/product.service", () => ({
  getProductById: jest.fn(),
}));

process.env.JWT_SECRET = "test-secret-key";

const app = require("../src/app");
const Cart = require("../src/models/cart.model");
const { getProductById } = require("../src/services/product.service");

const BASE = "/api/cart";

const newId = () => new mongoose.Types.ObjectId().toString();

const USER = newId();
const OTHER_USER = newId();
const MOUSE = newId();
const SHIRT = newId();
const MUG = newId();

const tokenFor = (role = "user", id = USER) =>
  jwt.sign({ id, role, username: "test-user" }, process.env.JWT_SECRET, {
    expiresIn: "1d",
  });
const cookieFor = (role, id) => [`token=${tokenFor(role, id)}`];

const makeProducts = () => ({
  [MOUSE]: {
    _id: MOUSE,
    title: "Wireless Mouse",
    status: "active",
    price: { amount: 799, currency: "INR" },
    images: [
      {
        url: "https://ik.imagekit.io/test/mouse.jpg",
        thumbnailUrl: "https://ik.imagekit.io/test/thumb/mouse.jpg",
      },
    ],
    variants: [{ sku: "MOUSE-BLK", title: "Black", stock: 10 }],
  },
  [SHIRT]: {
    _id: SHIRT,
    title: "T-Shirt",
    status: "active",
    price: { amount: 500, currency: "INR" },
    images: [],
    variants: [
      { sku: "SHIRT-M", title: "M", stock: 5 },
      { sku: "SHIRT-L", title: "L", stock: 3 },
    ],
  },
  [MUG]: {
    _id: MUG,
    title: "Mug",
    status: "active",
    price: { amount: 20, currency: "USD" },
    images: [],
    variants: [{ sku: "MUG-1", title: "Default", stock: 5 }],
  },
});

const httpError = (status) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status } });

let products;

const add = (productId, variantSku, quantity, cookie = cookieFor()) =>
  request(app)
    .post(`${BASE}/items`)
    .set("Cookie", cookie)
    .send({ productId, variantSku, quantity });

const getCart = (cookie = cookieFor()) =>
  request(app).get(BASE).set("Cookie", cookie);

const patch = (productId, body, cookie = cookieFor()) =>
  request(app)
    .patch(`${BASE}/items/${productId}`)
    .set("Cookie", cookie)
    .send(body);

const remove = (productId, variantSku, cookie = cookieFor()) =>
  request(app)
    .delete(`${BASE}/items/${productId}`)
    .query(variantSku ? { variantSku } : {})
    .set("Cookie", cookie);

beforeAll(async () => {
  await connect();
  await Cart.init();
});
afterAll(disconnect);

beforeEach(async () => {
  await Cart.deleteMany({});
  products = makeProducts();
  getProductById.mockReset();
  getProductById.mockImplementation(async (id) => {
    const product = products[id];
    if (!product) throw httpError(404);
    return product;
  });
});

describe("GET /api/cart", () => {
  it("returns an empty cart when the user has none", async () => {
    const res = await getCart();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], totals: {}, itemCount: 0 });
  });

  it("returns fresh prices, line totals and totals", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    products[MOUSE].price.amount = 699;

    const res = await getCart();

    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({
      productId: MOUSE,
      title: "Wireless Mouse",
      image: "https://ik.imagekit.io/test/thumb/mouse.jpg",
      variantSku: "MOUSE-BLK",
      variantTitle: "Black",
      quantity: 2,
      price: { amount: 699, currency: "INR" },
      lineTotal: 1398,
      available: true,
    });
    expect(res.body.totals).toEqual({ INR: 1398 });
    expect(res.body.itemCount).toBe(2);
  });

  it("groups totals by currency", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);
    await add(MUG, "MUG-1", 2);

    const res = await getCart();

    expect(res.body.totals).toEqual({ INR: 799, USD: 40 });
    expect(res.body.itemCount).toBe(3);
  });

  it("shows two variants of one product as separate lines", async () => {
    await add(SHIRT, "SHIRT-M", 1);
    await add(SHIRT, "SHIRT-L", 2);

    const res = await getCart();

    expect(res.body.items).toHaveLength(2);
    expect(res.body.items.map((i) => i.variantSku).sort()).toEqual([
      "SHIRT-L",
      "SHIRT-M",
    ]);
    expect(res.body.totals).toEqual({ INR: 1500 });
  });

  it("flags an item when the product service call fails", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);
    getProductById.mockRejectedValueOnce(httpError(500));

    const res = await getCart();

    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({
      productId: MOUSE,
      available: false,
      reason: "unavailable",
    });
    expect(res.body.totals).toEqual({});
  });

  it("flags a product that no longer exists", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);
    delete products[MOUSE];

    const res = await getCart();

    expect(res.body.items[0]).toMatchObject({
      available: false,
      reason: "unavailable",
    });
    expect(res.body.totals).toEqual({});
  });

  it("flags a variant that was removed", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);
    products[MOUSE].variants = [];

    const res = await getCart();

    expect(res.body.items[0]).toMatchObject({
      available: false,
      reason: "variant_unavailable",
    });
  });

  it("flags an archived product", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);
    products[MOUSE].status = "archived";

    const res = await getCart();

    expect(res.body.items[0]).toMatchObject({
      available: false,
      reason: "unavailable",
    });
  });

  it("flags an item when stock dropped below the cart quantity", async () => {
    await add(MOUSE, "MOUSE-BLK", 5);
    products[MOUSE].variants[0].stock = 2;

    const res = await getCart();

    expect(res.body.items[0]).toMatchObject({
      available: false,
      reason: "insufficient_stock",
      stock: 2,
    });
    expect(res.body.totals).toEqual({});
  });

  it("accepts a Bearer token", async () => {
    const res = await request(app)
      .get(BASE)
      .set("Authorization", `Bearer ${tokenFor()}`);

    expect(res.status).toBe(200);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get(BASE);

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Unauthorized: no token provided");
  });

  it("forbids a seller", async () => {
    const res = await getCart(cookieFor("seller"));

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Forbidden: insufficient role");
  });
});

describe("POST /api/cart/items", () => {
  it("adds an item and stores it", async () => {
    const res = await add(MOUSE, "MOUSE-BLK", 2);

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Product added to cart successfully");
    expect(res.body.cart.items[0]).toMatchObject({
      productId: MOUSE,
      variantSku: "MOUSE-BLK",
      variantTitle: "Black",
      quantity: 2,
    });

    const saved = await Cart.findOne({ user: USER });
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0].quantity).toBe(2);
  });

  it("ignores a price sent by the client", async () => {
    const res = await request(app)
      .post(`${BASE}/items`)
      .set("Cookie", cookieFor())
      .send({
        productId: MOUSE,
        variantSku: "MOUSE-BLK",
        quantity: 1,
        price: { amount: 1 },
      });
    expect(res.status).toBe(200);

    const cart = await getCart();
    expect(cart.body.items[0].lineTotal).toBe(799);
  });

  it("merges the same product and variant into one line", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    const res = await add(MOUSE, "MOUSE-BLK", 3);

    expect(res.body.cart.items).toHaveLength(1);
    expect(res.body.cart.items[0].quantity).toBe(5);
  });

  it("keeps different variants as separate lines", async () => {
    await add(SHIRT, "SHIRT-M", 1);
    const res = await add(SHIRT, "SHIRT-L", 1);

    expect(res.body.cart.items).toHaveLength(2);
  });

  it("rejects missing fields", async () => {
    const bodies = [
      { variantSku: "MOUSE-BLK", quantity: 1 },
      { productId: MOUSE, quantity: 1 },
      { productId: MOUSE, variantSku: "MOUSE-BLK" },
    ];

    for (const body of bodies) {
      const res = await request(app)
        .post(`${BASE}/items`)
        .set("Cookie", cookieFor())
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(getProductById).not.toHaveBeenCalled();
    expect(await Cart.countDocuments()).toBe(0);
  });

  it("rejects an invalid quantity", async () => {
    for (const quantity of [0, -1, 1.5, "2"]) {
      const res = await add(MOUSE, "MOUSE-BLK", quantity);
      expect(res.status).toBe(400);
    }
    expect(await Cart.countDocuments()).toBe(0);
  });

  it("rejects an invalid product id without calling the product service", async () => {
    const res = await add("not-an-id", "MOUSE-BLK", 1);

    expect(res.status).toBe(400);
    expect(getProductById).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown product", async () => {
    const res = await add(newId(), "MOUSE-BLK", 1);

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Product not found");
  });

  it("returns 502 when the product service is down", async () => {
    getProductById.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const res = await add(MOUSE, "MOUSE-BLK", 1);

    expect(res.status).toBe(502);
    expect(res.body.message).toBe("Product service is unavailable");
    expect(await Cart.countDocuments()).toBe(0);
  });

  it("rejects an inactive product", async () => {
    products[MOUSE].status = "archived";

    const res = await add(MOUSE, "MOUSE-BLK", 1);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("This product is not available");
  });

  it("returns 404 for an unknown variant", async () => {
    const res = await add(MOUSE, "NOPE", 1);

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Product variant not found");
  });

  it("rejects a quantity above stock", async () => {
    const res = await add(MOUSE, "MOUSE-BLK", 11);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Only 10 items are available");
    expect(await Cart.countDocuments()).toBe(0);
  });

  it("counts what is already in the cart when checking stock", async () => {
    await add(MOUSE, "MOUSE-BLK", 6);

    const res = await add(MOUSE, "MOUSE-BLK", 5);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Only 10 items are available");
    const saved = await Cart.findOne({ user: USER });
    expect(saved.items[0].quantity).toBe(6);
  });

  it("keeps carts separate for each user", async () => {
    await add(MOUSE, "MOUSE-BLK", 2, cookieFor("user", USER));

    const other = await getCart(cookieFor("user", OTHER_USER));

    expect(other.body.items).toEqual([]);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .post(`${BASE}/items`)
      .send({ productId: MOUSE, variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(401);
  });

  it("forbids a seller", async () => {
    const res = await add(MOUSE, "MOUSE-BLK", 1, cookieFor("seller"));

    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/cart/items/:productId", () => {
  it("updates the quantity", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);

    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Cart quantity updated successfully");
    const saved = await Cart.findOne({ user: USER });
    expect(saved.items[0].quantity).toBe(5);
  });

  it("rejects a missing or invalid body", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);

    const bodies = [
      { quantity: 1 },
      { variantSku: "MOUSE-BLK" },
      { variantSku: "MOUSE-BLK", quantity: 0 },
      { variantSku: "MOUSE-BLK", quantity: 1.5 },
    ];

    for (const body of bodies) {
      const res = await patch(MOUSE, body);
      expect(res.status).toBe(400);
    }
  });

  it("rejects an invalid product id", async () => {
    const res = await patch("not-an-id", {
      variantSku: "MOUSE-BLK",
      quantity: 1,
    });

    expect(res.status).toBe(400);
  });

  it("returns 404 when the user has no cart", async () => {
    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Cart not found");
  });

  it("returns 404 when the item is not in the cart", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);

    const res = await patch(SHIRT, { variantSku: "SHIRT-M", quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Cart item not found");
  });

  it("rejects a quantity above stock", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);

    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 11 });

    expect(res.status).toBe(400);
    const saved = await Cart.findOne({ user: USER });
    expect(saved.items[0].quantity).toBe(2);
  });

  it("returns 404 when the variant no longer exists", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    products[MOUSE].variants = [];

    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Product variant not found");
  });

  it("returns 404 when the product no longer exists", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    delete products[MOUSE];

    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Product not found");
  });

  it("returns 502 when the product service is down", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    getProductById.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const res = await patch(MOUSE, { variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(502);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .patch(`${BASE}/items/${MOUSE}`)
      .send({ variantSku: "MOUSE-BLK", quantity: 1 });

    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/cart/items/:productId", () => {
  it("removes only the given variant line", async () => {
    await add(SHIRT, "SHIRT-M", 1);
    await add(SHIRT, "SHIRT-L", 2);

    const res = await remove(SHIRT, "SHIRT-M");

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Product removed from cart successfully");
    const saved = await Cart.findOne({ user: USER });
    expect(saved.items.map((i) => i.variantSku)).toEqual(["SHIRT-L"]);
  });

  it("requires a variantSku", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);

    const res = await remove(MOUSE);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Variant SKU is required");
  });

  it("returns 404 when the user has no cart", async () => {
    const res = await remove(MOUSE, "MOUSE-BLK");

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Cart not found");
  });

  it("returns 404 when the item is not in the cart", async () => {
    await add(MOUSE, "MOUSE-BLK", 1);

    const res = await remove(MOUSE, "OTHER-SKU");

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Cart item not found");
  });

  it("rejects an invalid product id", async () => {
    const res = await remove("not-an-id", "MOUSE-BLK");

    expect(res.status).toBe(400);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .delete(`${BASE}/items/${MOUSE}`)
      .query({ variantSku: "MOUSE-BLK" });

    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/cart", () => {
  it("clears the whole cart", async () => {
    await add(MOUSE, "MOUSE-BLK", 2);
    await add(SHIRT, "SHIRT-M", 1);

    const res = await request(app).delete(BASE).set("Cookie", cookieFor());

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Cart cleared successfully");
    expect((await getCart()).body.items).toEqual([]);
  });

  it("is idempotent when there is no cart", async () => {
    const res = await request(app).delete(BASE).set("Cookie", cookieFor());

    expect(res.status).toBe(200);
  });

  it("clears only the caller's cart", async () => {
    await add(MOUSE, "MOUSE-BLK", 1, cookieFor("user", USER));
    await add(MOUSE, "MOUSE-BLK", 3, cookieFor("user", OTHER_USER));

    await request(app).delete(BASE).set("Cookie", cookieFor("user", USER));

    const other = await getCart(cookieFor("user", OTHER_USER));
    expect(other.body.items[0].quantity).toBe(3);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).delete(BASE);

    expect(res.status).toBe(401);
  });
});