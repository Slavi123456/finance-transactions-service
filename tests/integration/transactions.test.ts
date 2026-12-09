import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { sql } from "drizzle-orm";
import { createApp } from "../../src/app.js";
import { db, pool } from "../../src/db/client.js";

const app = createApp();
const secret = process.env.JWT_ACCESS_SECRET as string;

const tokenFor = (userId: string) => jwt.sign({ sub: userId }, secret, { expiresIn: "5m" });
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const alice = tokenFor(crypto.randomUUID());
const bob = tokenFor(crypto.randomUUID());

async function seed(token: string) {
  const category = await request(app)
    .post("/api/v1/categories")
    .set(auth(token))
    .send({ name: "dairy" });
  const product = await request(app)
    .post("/api/v1/products")
    .set(auth(token))
    .send({ name: "Milk 1L", categoryId: category.body.id });
  const purchase = await request(app)
    .post("/api/v1/purchases")
    .set(auth(token))
    .send({ productId: product.body.id, price: 1.2, shop: "Lidl", purchasedOn: "2026-03-05" });
  return {
    categoryId: category.body.id as string,
    productId: product.body.id as string,
    purchaseId: purchase.body.id as string,
  };
}

beforeEach(async () => {
  await db.execute(sql`TRUNCATE purchases, products, categories CASCADE`);
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("returns 401 without a token", async () => {
    const res = await request(app).get("/api/v1/purchases");
    expect(res.status).toBe(401);
  });
});

describe("user isolation", () => {
  it("hides one user's data from another", async () => {
    const ids = await seed(alice);

    const list = await request(app).get("/api/v1/purchases").set(auth(bob));
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(0);

    expect(
      (await request(app).get(`/api/v1/purchases/${ids.purchaseId}`).set(auth(bob))).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/v1/purchases/${ids.purchaseId}`).set(auth(bob))).status,
    ).toBe(404);
    expect(
      (await request(app).get(`/api/v1/products/${ids.productId}`).set(auth(bob))).status,
    ).toBe(404);
  });

  it("does not let a user buy another user's product", async () => {
    const ids = await seed(alice);
    const res = await request(app)
      .post("/api/v1/purchases")
      .set(auth(bob))
      .send({ productId: ids.productId, price: 5, purchasedOn: "2026-03-06" });
    expect(res.status).toBe(404);
  });
});

describe("rules", () => {
  it("refuses to delete a product that has purchases", async () => {
    const ids = await seed(alice);
    const res = await request(app).delete(`/api/v1/products/${ids.productId}`).set(auth(alice));
    expect(res.status).toBe(409);
  });

  it("returns 400 for a negative price", async () => {
    const ids = await seed(alice);
    const res = await request(app)
      .post("/api/v1/purchases")
      .set(auth(alice))
      .send({ productId: ids.productId, price: -1, purchasedOn: "2026-03-06" });
    expect(res.status).toBe(400);
  });
});

describe("analytics", () => {
  it("sums spending per category", async () => {
    const ids = await seed(alice);
    await request(app)
      .post("/api/v1/purchases")
      .set(auth(alice))
      .send({ productId: ids.productId, price: 1.3, purchasedOn: "2026-03-10" });

    const res = await request(app)
      .get("/api/v1/analytics/spending-by-category?from=2026-01-01&to=2026-12-31")
      .set(auth(alice));

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].category).toBe("dairy");
    expect(res.body[0].total).toBeCloseTo(2.5);
  });

  it("returns the cheapest products from the SQL function", async () => {
    await seed(alice);
    const res = await request(app)
      .get("/api/v1/analytics/cheapest-products?from=2026-01-01&to=2026-12-31&limit=5")
      .set(auth(alice));

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      category: "dairy",
      month: "2026-03",
      product: "Milk 1L",
      rank: 1,
    });
  });
});
