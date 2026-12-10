const bcrypt = require("bcryptjs");
const request = require("supertest");
const { connect, disconnect } = require("./setup/db");
const jwt = require("jsonwebtoken");

jest.mock("../src/db/redis", () => ({
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue("OK"),
}));

process.env.JWT_SECRET = "test-secret-key";

const app = require("../src/app");
const userModel = require("../src/models/user.model");

jest.setTimeout(60000);

beforeAll(async () => {
  await connect();
  await userModel.init();
});

beforeEach(async () => {
  await userModel.deleteMany({});
});

afterAll(disconnect);

describe("POST /api/auth/register", () => {
  const registration = {
    username: "test-user",
    email: "test@example.com",
    password: "secure-password",
    fullName: {
      firstName: "Test",
      lastName: "User",
    },
  };

  it("creates a user and does not return the password", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send(registration);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      message: "User registered successfully",
      user: {
        username: registration.username,
        email: registration.email,
        fullName: registration.fullName,
        role: "user",
      },
    });
    expect(response.body.user.password).toBeUndefined();

    const savedUser = await userModel
      .findOne({ email: registration.email })
      .select("+password");
    expect(savedUser).not.toBeNull();
    expect(
      await bcrypt.compare(registration.password, savedUser.password),
    ).toBe(true);
  });

  it("rejects incomplete registration details", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send({ ...registration, fullName: { firstName: "Test" } });

    expect(response.status).toBe(400);
    expect(await userModel.countDocuments()).toBe(0);
  });

  it("rejects an existing username or email", async () => {
    await request(app).post("/api/auth/register").send(registration);
    const response = await request(app)
      .post("/api/auth/register")
      .send({ ...registration, username: "another-user" });

    expect(response.status).toBe(409);
    expect(await userModel.countDocuments()).toBe(1);
  });
});
describe("POST /api/auth/register-seller", () => {
  const sellerRegistration = {
    username: "test-seller",
    email: "seller@example.com",
    password: "secure-password",
    fullName: {
      firstName: "Test",
      lastName: "Seller",
    },
  };

  const tokenFrom = (res) =>
    res.headers["set-cookie"][0].split(";")[0].replace("token=", "");

  it("creates a seller and puts the seller role in the token", async () => {
    const res = await request(app)
      .post("/api/auth/register-seller")
      .send(sellerRegistration);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      message: "Seller registered successfully",
      user: {
        username: sellerRegistration.username,
        email: sellerRegistration.email,
        role: "seller",
      },
    });
    expect(res.body.user.password).toBeUndefined();

    const decoded = jwt.decode(tokenFrom(res));
    expect(decoded.role).toBe("seller");
    expect(decoded.username).toBe("test-seller");

    const saved = await userModel.findOne({ email: sellerRegistration.email });
    expect(saved.role).toBe("seller");
  });

  it("lets the new seller call /me right away", async () => {
    const res = await request(app)
      .post("/api/auth/register-seller")
      .send(sellerRegistration);

    const me = await request(app)
      .get("/api/auth/me")
      .set("Cookie", res.headers["set-cookie"]);

    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe("seller");
  });

  it("does not let /register create a seller through the body", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ ...sellerRegistration, role: "seller" });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("user");

    const saved = await userModel.findOne({ email: sellerRegistration.email });
    expect(saved.role).toBe("user");
  });

  it("rejects an email that is already registered as a normal user", async () => {
    await request(app).post("/api/auth/register").send(sellerRegistration);

    const res = await request(app)
      .post("/api/auth/register-seller")
      .send({ ...sellerRegistration, username: "another-seller" });

    expect(res.status).toBe(409);
    expect(await userModel.countDocuments()).toBe(1);
  });

  it("rejects incomplete registration details", async () => {
    const res = await request(app)
      .post("/api/auth/register-seller")
      .send({ ...sellerRegistration, fullName: { firstName: "Test" } });

    expect(res.status).toBe(400);
    expect(await userModel.countDocuments()).toBe(0);
  });
});