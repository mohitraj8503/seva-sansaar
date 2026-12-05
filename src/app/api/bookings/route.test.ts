import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const { getAdminDbMock, verifyTokenMock, sendBookingConfirmationMock, checkRateLimitMock } = vi.hoisted(() => ({
  getAdminDbMock: vi.fn(),
  verifyTokenMock: vi.fn(),
  sendBookingConfirmationMock: vi.fn(),
  checkRateLimitMock: vi.fn(),
}));

vi.mock("@/lib/firebase/admin", () => ({ getAdminDb: getAdminDbMock }));
vi.mock("@/lib/auth-helpers", () => ({ verifyToken: verifyTokenMock }));
vi.mock("@/lib/notifications/send", () => ({ sendBookingConfirmation: sendBookingConfirmationMock }));
vi.mock("@/lib/phone", () => ({ normalizePhone: vi.fn((phone: string) => phone) }));
vi.mock("@/lib/validation", async () => import("../../../lib/validation"));
vi.mock("@/lib/rate-limiter", () => ({
  checkRateLimit: checkRateLimitMock,
  getClientIp: vi.fn(() => "127.0.0.1"),
  RATE_LIMITS: { BOOKING_CREATE: { max: 20, windowMs: 600_000 } },
}));

function createMemoryFirestore() {
  const documents = new Map<string, Record<string, unknown>>();
  const transaction = {
    get: async (reference: { id: string }) => ({
      exists: documents.has(reference.id),
      data: () => documents.get(reference.id),
    }),
    create: (reference: { id: string }, data: Record<string, unknown>) => {
      if (documents.has(reference.id)) throw new Error("Document already exists");
      documents.set(reference.id, data);
    },
  };
  const db = {
    collection: vi.fn(() => ({ doc: (id: string) => ({ id }) })),
    runTransaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
  };

  return { db, documents };
}

function request(
  paymentMethod: "CASH" | "UPI",
  idempotencyKey: string,
  overrides: Record<string, unknown> = {},
) {
  return new NextRequest("http://localhost/api/bookings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      guestBooking: true,
      businessId: "business-1",
      businessName: "Test Service",
      service: "Repair (Standard Package)",
      date: "2027-01-15",
      timeSlot: "11:00 AM",
      userName: "Test Customer",
      userPhone: "9123456789",
      address: "12 Example Road, Pune",
      amount: 899,
      paymentMethod,
      idempotencyKey,
      ...overrides,
    }),
  });
}

describe("POST /api/bookings payment persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyTokenMock.mockResolvedValue(null);
    checkRateLimitMock.mockReturnValue({ allowed: true, resetAt: Date.now() + 60_000 });
    sendBookingConfirmationMock.mockResolvedValue({ email: false, sms: false });
  });

  it("writes cash bookings and payment-later status in one booking record", async () => {
    const { db, documents } = createMemoryFirestore();
    getAdminDbMock.mockReturnValue(db);

    const response = await POST(request("CASH", "7c719df0-208d-4c54-9c2b-90669a1e11d1"));
    const body = await response.json();
    const saved = documents.get(body.id);

    expect(response.status).toBe(201);
    expect(body).toMatchObject({ status: "pending", paymentMethod: "CASH", paymentStatus: "PAY_LATER" });
    expect(saved).toMatchObject({
      status: "pending",
      paymentMethod: "CASH",
      paymentStatus: "PAY_LATER",
      estimatedAmount: 899,
      customerName: "Test Customer",
      serviceLabel: "Repair (Standard Package)",
      userId: "guest:9123456789",
    });
    expect(db.runTransaction).toHaveBeenCalledOnce();
  });

  it("writes UPI bookings as pending without marking them paid", async () => {
    const { db, documents } = createMemoryFirestore();
    getAdminDbMock.mockReturnValue(db);

    const response = await POST(request("UPI", "7c719df0-208d-4c54-9c2b-90669a1e11d2"));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body).toMatchObject({ status: "pending", paymentMethod: "UPI", paymentStatus: "PENDING" });
    expect(documents.get(body.id)).toMatchObject({ paymentMethod: "UPI", paymentStatus: "PENDING" });
    expect([...documents.values()].some((booking) => booking.paymentStatus === "PAID")).toBe(false);
  });

  it("rejects an invalid phone number before writing a booking", async () => {
    const { db, documents } = createMemoryFirestore();
    getAdminDbMock.mockReturnValue(db);

    const response = await POST(request(
      "CASH",
      "7c719df0-208d-4c54-9c2b-90669a1e11d5",
      { userPhone: "12345" },
    ));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Validation failed",
      details: { userPhone: "Please enter a valid 10-digit phone number." },
    });
    expect(db.runTransaction).not.toHaveBeenCalled();
    expect(documents.size).toBe(0);
  });

  it("returns the existing record for a repeated identical request", async () => {
    const { db, documents } = createMemoryFirestore();
    getAdminDbMock.mockReturnValue(db);
    const key = "7c719df0-208d-4c54-9c2b-90669a1e11d3";

    const first = await POST(request("UPI", key));
    const second = await POST(request("UPI", key));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(documents.size).toBe(1);
  });

  it("returns a useful configuration error when Firebase Admin is not configured", async () => {
    getAdminDbMock.mockReturnValue(null);

    const response = await POST(request("CASH", "7c719df0-208d-4c54-9c2b-90669a1e11d4"));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Booking service is not configured. Please contact support.",
    });
  });

  it("returns a retryable error when Firestore reports a numeric unavailable status", async () => {
    const { db, documents } = createMemoryFirestore();
    db.runTransaction.mockRejectedValue(Object.assign(new Error("Firestore unavailable"), { code: 14 }));
    getAdminDbMock.mockReturnValue(db);

    const response = await POST(request("CASH", "7c719df0-208d-4c54-9c2b-90669a1e11d6"));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Booking database is temporarily unavailable. Please try again shortly.",
    });
    expect(documents.size).toBe(0);
  });
});
