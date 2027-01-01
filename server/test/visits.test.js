const { app, prisma, request, registerBusiness, createStaff, createCustomer } = require("./helpers");

afterAll(() => prisma.$disconnect());

async function loginAs(ownerToken, role) {
  const staff = await createStaff(ownerToken, { role });
  const res = await request(app).post("/api/auth/login").send({ email: staff.email, password: staff.password });
  return { token: res.body.token, user: res.body.user };
}

const shopLoc = { latitude: 33.8209, longitude: 72.6621 };

describe("visit check-in / check-out", () => {
  it("lets an order booker check in to a shop", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const res = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({
      customerId: c.id, ...shopLoc
    });
    expect(res.status).toBe(201);
    expect(res.body.visit.customerId).toBe(c.id);
    expect(res.body.visit.checkOutAt).toBeNull();
  });

  it("blocks anyone but an order booker from checking in", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const staff = await loginAs(token, "STAFF");
    const res = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${staff.token}`).send({
      customerId: c.id, ...shopLoc
    });
    expect(res.status).toBe(403);
  });

  it("404s checking in to a shop from another business", async () => {
    const { token } = await registerBusiness();
    const other = await registerBusiness();
    const otherShop = await createCustomer(other.token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const res = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({
      customerId: otherShop.id, ...shopLoc
    });
    expect(res.status).toBe(404);
  });

  it("blocks a second check-in while one is still open", async () => {
    const { token } = await registerBusiness();
    const shopA = await createCustomer(token, { shopName: "Shop A" });
    const shopB = await createCustomer(token, { shopName: "Shop B" });
    const booker = await loginAs(token, "ORDER_BOOKER");
    await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: shopA.id, ...shopLoc });
    const res = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: shopB.id, ...shopLoc });
    expect(res.status).toBe(409);
  });

  it("checks out and computes a duration", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });
    const visitId = checkIn.body.visit.id;

    const res = await request(app).post(`/api/visits/${visitId}/check-out`).set("Authorization", `Bearer ${booker.token}`).send(shopLoc);
    expect(res.status).toBe(200);
    expect(res.body.visit.checkOutAt).toBeTruthy();
    expect(res.body.visit.durationSeconds).toBeGreaterThanOrEqual(0);
  });

  it("allows checking in again once checked out", async () => {
    const { token } = await registerBusiness();
    const shopA = await createCustomer(token, { shopName: "Shop A" });
    const shopB = await createCustomer(token, { shopName: "Shop B" });
    const booker = await loginAs(token, "ORDER_BOOKER");
    const first = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: shopA.id, ...shopLoc });
    await request(app).post(`/api/visits/${first.body.visit.id}/check-out`).set("Authorization", `Bearer ${booker.token}`).send(shopLoc);

    const second = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: shopB.id, ...shopLoc });
    expect(second.status).toBe(201);
  });

  it("rejects checking out of a visit that isn't yours", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const bookerA = await loginAs(token, "ORDER_BOOKER");
    const bookerB = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${bookerA.token}`).send({ customerId: c.id, ...shopLoc });

    const res = await request(app).post(`/api/visits/${checkIn.body.visit.id}/check-out`).set("Authorization", `Bearer ${bookerB.token}`).send(shopLoc);
    expect(res.status).toBe(404);
  });

  it("rejects checking out twice", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });
    await request(app).post(`/api/visits/${checkIn.body.visit.id}/check-out`).set("Authorization", `Bearer ${booker.token}`).send(shopLoc);

    const res = await request(app).post(`/api/visits/${checkIn.body.visit.id}/check-out`).set("Authorization", `Bearer ${booker.token}`).send(shopLoc);
    expect(res.status).toBe(400);
  });
});

describe("location pings", () => {
  it("records a ping tied to an open visit", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });

    const res = await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send({
      visitId: checkIn.body.visit.id, ...shopLoc
    });
    expect(res.status).toBe(201);
    expect(res.body.ping.visitId).toBe(checkIn.body.visit.id);
  });

  it("records a ping while travelling, with no visit attached", async () => {
    const { token } = await registerBusiness();
    const booker = await loginAs(token, "ORDER_BOOKER");
    const res = await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send(shopLoc);
    expect(res.status).toBe(201);
    expect(res.body.ping.visitId).toBeNull();
  });

  it("404s a ping against someone else's visit", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const bookerA = await loginAs(token, "ORDER_BOOKER");
    const bookerB = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${bookerA.token}`).send({ customerId: c.id, ...shopLoc });

    const res = await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${bookerB.token}`).send({
      visitId: checkIn.body.visit.id, ...shopLoc
    });
    expect(res.status).toBe(404);
  });
});

describe("viewing visits and routes", () => {
  it("lets an owner see every booker's visits", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token, { shopName: "Malik General Store" });
    const booker = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });
    await request(app).post(`/api/visits/${checkIn.body.visit.id}/check-out`).set("Authorization", `Bearer ${booker.token}`).send(shopLoc);

    const res = await request(app).get("/api/visits").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.visits).toHaveLength(1);
    expect(res.body.visits[0].customer.shopName).toBe("Malik General Store");
    expect(res.body.visits[0].durationSeconds).toBeGreaterThanOrEqual(0);
  });

  it("limits a booker to only their own visits, even if they ask for someone else's userId", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const bookerA = await loginAs(token, "ORDER_BOOKER");
    const bookerB = await loginAs(token, "ORDER_BOOKER");
    await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${bookerA.token}`).send({ customerId: c.id, ...shopLoc });

    const res = await request(app).get(`/api/visits?userId=${bookerA.user.id}`).set("Authorization", `Bearer ${bookerB.token}`);
    expect(res.status).toBe(200);
    expect(res.body.visits).toHaveLength(0); // bookerB sees only their own (none), not bookerA's
  });

  it("returns a visit's ping trail in order, visible to the owner", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });
    await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send({ visitId: checkIn.body.visit.id, latitude: 33.821, longitude: 72.662 });
    await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send({ visitId: checkIn.body.visit.id, latitude: 33.8211, longitude: 72.6622 });

    const res = await request(app).get(`/api/visits/${checkIn.body.visit.id}/pings`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.pings).toHaveLength(2);
  });

  it("blocks one booker from reading another booker's visit pings", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const bookerA = await loginAs(token, "ORDER_BOOKER");
    const bookerB = await loginAs(token, "ORDER_BOOKER");
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${bookerA.token}`).send({ customerId: c.id, ...shopLoc });

    const res = await request(app).get(`/api/visits/${checkIn.body.visit.id}/pings`).set("Authorization", `Bearer ${bookerB.token}`);
    expect(res.status).toBe(403);
  });

  it("returns a booker's full-day route across both a visit ping and a travelling ping", async () => {
    const { token } = await registerBusiness();
    const c = await createCustomer(token);
    const booker = await loginAs(token, "ORDER_BOOKER");
    await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send(shopLoc); // travelling
    const checkIn = await request(app).post("/api/visits/check-in").set("Authorization", `Bearer ${booker.token}`).send({ customerId: c.id, ...shopLoc });
    await request(app).post("/api/visits/pings").set("Authorization", `Bearer ${booker.token}`).send({ visitId: checkIn.body.visit.id, ...shopLoc });

    const res = await request(app).get("/api/visits/route").set("Authorization", `Bearer ${booker.token}`);
    expect(res.status).toBe(200);
    expect(res.body.pings).toHaveLength(2);
  });
});
