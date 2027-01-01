const express = require("express");
const { z } = require("zod");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();

router.use(requireAuth);

const coords = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180)
};

const checkInSchema = z.object({
  customerId: z.string().min(1),
  ...coords
});

// Starts a visit at a shop. An order booker can only ever have one open
// visit at a time — checking in somewhere new without checking out of the
// last stop would make both visits' durations meaningless, so it's blocked
// outright rather than silently overlapping.
router.post("/check-in", requireRole("ORDER_BOOKER"), async (req, res) => {
  const parsed = checkInSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message });
  }
  const { customerId, latitude, longitude } = parsed.data;

  const customer = await prisma.customer.findFirst({
    where: { id: customerId, businessId: req.user.businessId }
  });
  if (!customer) return res.status(404).json({ error: "Shop not found" });

  const openVisit = await prisma.visit.findFirst({
    where: { businessId: req.user.businessId, userId: req.user.id, checkOutAt: null }
  });
  if (openVisit) {
    return res.status(409).json({ error: "You're still checked in somewhere else. Check out first." });
  }

  const visit = await prisma.visit.create({
    data: {
      businessId: req.user.businessId,
      userId: req.user.id,
      customerId,
      checkInLatitude: latitude,
      checkInLongitude: longitude
    }
  });
  res.status(201).json({ visit });
});

const checkOutSchema = z.object(coords);

router.post("/:id/check-out", requireRole("ORDER_BOOKER"), async (req, res) => {
  const parsed = checkOutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message });
  }
  const visit = await prisma.visit.findFirst({
    where: { id: req.params.id, businessId: req.user.businessId, userId: req.user.id }
  });
  if (!visit) return res.status(404).json({ error: "Visit not found" });
  if (visit.checkOutAt) return res.status(400).json({ error: "Already checked out of this visit" });

  const checkOutAt = new Date();
  const durationSeconds = Math.round((checkOutAt.getTime() - visit.checkInAt.getTime()) / 1000);
  const updated = await prisma.visit.update({
    where: { id: visit.id },
    data: {
      checkOutAt,
      checkOutLatitude: parsed.data.latitude,
      checkOutLongitude: parsed.data.longitude,
      durationSeconds
    }
  });
  res.json({ visit: updated });
});

const pingSchema = z.object({
  visitId: z.string().min(1).optional().nullable(),
  ...coords
});

// One GPS breadcrumb. Sent periodically by the mobile app while an order
// booker is out on their route, whether checked in at a shop (visitId set)
// or travelling between two of them (visitId omitted) — together a day's
// pings trace the actual route taken.
router.post("/pings", requireRole("ORDER_BOOKER"), async (req, res) => {
  const parsed = pingSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message });
  }
  const { visitId, latitude, longitude } = parsed.data;

  if (visitId) {
    const visit = await prisma.visit.findFirst({
      where: { id: visitId, businessId: req.user.businessId, userId: req.user.id }
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
  }

  const ping = await prisma.locationPing.create({
    data: {
      businessId: req.user.businessId,
      userId: req.user.id,
      visitId: visitId || null,
      latitude,
      longitude
    }
  });
  res.status(201).json({ ping });
});

// Lists visits for reporting: an owner can see any booker's (optionally
// filtered to one), a booker only ever sees their own — the where-clause
// enforces that regardless of what's asked for in the query string.
router.get("/", async (req, res) => {
  const { userId, customerId, from, to } = req.query;
  const where = { businessId: req.user.businessId };
  if (req.user.role === "OWNER") {
    if (userId) where.userId = userId;
  } else {
    where.userId = req.user.id;
  }
  if (customerId) where.customerId = customerId;
  if (from || to) {
    where.checkInAt = {};
    if (from) where.checkInAt.gte = new Date(from);
    if (to) where.checkInAt.lte = new Date(to);
  }

  const visits = await prisma.visit.findMany({
    where,
    include: {
      customer: { select: { shopName: true, address: true, latitude: true, longitude: true } },
      user: { select: { name: true } }
    },
    orderBy: { checkInAt: "desc" }
  });
  res.json({ visits });
});

// The full day's breadcrumb trail for one booker — every ping regardless of
// which visit (or no visit) it belongs to, in time order, so it can be
// drawn as one continuous route rather than one segment per shop.
router.get("/route", async (req, res) => {
  const { userId, from, to } = req.query;
  const targetUserId = req.user.role === "OWNER" && userId ? userId : req.user.id;
  const where = { businessId: req.user.businessId, userId: targetUserId };
  if (from || to) {
    where.recordedAt = {};
    if (from) where.recordedAt.gte = new Date(from);
    if (to) where.recordedAt.lte = new Date(to);
  }
  const pings = await prisma.locationPing.findMany({ where, orderBy: { recordedAt: "asc" } });
  res.json({ pings });
});

router.get("/:id/pings", async (req, res) => {
  const visit = await prisma.visit.findFirst({
    where: { id: req.params.id, businessId: req.user.businessId }
  });
  if (!visit) return res.status(404).json({ error: "Visit not found" });
  if (req.user.role !== "OWNER" && visit.userId !== req.user.id) {
    return res.status(403).json({ error: "Insufficient permissions" });
  }

  const pings = await prisma.locationPing.findMany({
    where: { visitId: visit.id },
    orderBy: { recordedAt: "asc" }
  });
  res.json({ visit, pings });
});

module.exports = router;
