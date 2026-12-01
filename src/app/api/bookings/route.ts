/**
 * A6 – POST /api/bookings — authenticated Firebase users OR guest booking (guestBooking: true)
 * GET /api/bookings — admin only (returns paginated bookings)
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth-helpers";
import { getAdminDb } from "@/lib/firebase/admin";
import { sendBookingConfirmation } from "@/lib/notifications/send";
import { normalizePhone } from "@/lib/phone";
import { validateBookingForm, sanitizeText, isValidDate, isValidTimeSlot } from "@/lib/validation";
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limiter";
import type { Booking, BookingPaymentMethod, BookingPaymentStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

type BookingCreateBody = Partial<Booking> & {
  guestBooking?: boolean;
  address?: string;
  landmark?: string;
  amount?: number;
  paymentMethod?: BookingPaymentMethod;
  idempotencyKey?: string;
};

class IdempotencyConflictError extends Error {}

function isSameBookingRequest(existing: Record<string, unknown>, booking: Omit<Booking, "id">) {
  const keys = [
    "businessId",
    "businessName",
    "userId",
    "userName",
    "userPhone",
    "userEmail",
    "service",
    "date",
    "timeSlot",
    "paymentMethod",
    "paymentStatus",
    "estimatedAmount",
    "notes",
    "address",
    "landmark",
  ] as const;
  return keys.every((key) => existing[key] === booking[key]);
}

function getScheduledAt(date: string, timeSlot: string) {
  const normalizedTime = timeSlot.toUpperCase().replace(/\s+/g, "");
  const period = normalizedTime.slice(-2);
  const time = normalizedTime.slice(0, -2);
  const [rawHours, minutes] = time.split(":");
  const hours = (Number(rawHours) % 12) + (period === "PM" ? 12 : 0);
  const localIndiaTime = `${date}T${String(hours).padStart(2, "0")}:${minutes}:00+05:30`;
  return new Date(localIndiaTime).toISOString();
}

/** Only allow POST and GET */
export async function GET(req: NextRequest) {
  try {
    // Admin-only endpoint
    const { requireAdminApi } = await import("@/lib/adminApiAuth");
    const isAdmin = await requireAdminApi(req).then(() => true).catch(() => false);
    if (!isAdmin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const db = getAdminDb();
    if (!db) return NextResponse.json({ error: "Database unavailable" }, { status: 503 });

    const { searchParams } = new URL(req.url);
    const limit = Math.min(parseInt(searchParams.get("limit") || "50", 10), 100);
    const offset = Math.max(parseInt(searchParams.get("offset") || "0", 10), 0);
    const statusFilter = searchParams.get("status");

    let query = db.collection("bookings").orderBy("createdAt", "desc");
    if (statusFilter) {
      query = query.where("status", "==", statusFilter);
    }

    const snapshot = await query.get();
    const allBookings = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const paginated = allBookings.slice(offset, offset + limit);

    return NextResponse.json({
      bookings: paginated,
      pagination: { total: allBookings.length, limit, offset, hasMore: offset + limit < allBookings.length },
    });
  } catch (err) {
    console.error("[GET /api/bookings]", err);
    return NextResponse.json({ error: "Failed to fetch bookings" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    // Rate limiting
    const ip = getClientIp(req.headers);
    const rateLimit = checkRateLimit(ip, RATE_LIMITS.BOOKING_CREATE.max, RATE_LIMITS.BOOKING_CREATE.windowMs);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many booking attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(Math.ceil((rateLimit.resetAt - Date.now()) / 1000)) } }
      );
    }

    const body = (await req.json()) as BookingCreateBody;

    // Validate required fields
    if (
      typeof body.businessId !== "string" ||
      typeof body.service !== "string" ||
      typeof body.date !== "string" ||
      typeof body.timeSlot !== "string" ||
      typeof body.businessName !== "string" ||
      !body.businessId.trim() ||
      !body.service.trim() ||
      !body.businessName.trim()
    ) {
      return NextResponse.json({ error: "Missing required booking fields" }, { status: 400 });
    }
    if (!isValidDate(body.date) || !isValidTimeSlot(body.timeSlot)) {
      return NextResponse.json({ error: "Choose a valid booking date and time." }, { status: 400 });
    }

    const paymentMethod = body.paymentMethod ?? "CASH";
    if (paymentMethod !== "CASH" && paymentMethod !== "UPI") {
      return NextResponse.json({ error: "Choose a valid payment method." }, { status: 400 });
    }
    const amount = body.amount ?? body.estimatedAmount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      return NextResponse.json({ error: "Booking amount must be a valid positive amount." }, { status: 400 });
    }

    const idempotencyKey = body.idempotencyKey;
    if (!idempotencyKey || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return NextResponse.json({ error: "Booking request is invalid. Please retry." }, { status: 400 });
    }

    // Sanitize inputs
    const service = sanitizeText(body.service, 100);
    const businessName = sanitizeText(body.businessName, 200);
    const notes = body.notes ? sanitizeText(body.notes, 500) : undefined;
    const address = body.address ? sanitizeText(body.address, 500) : undefined;
    const landmark = body.landmark ? sanitizeText(body.landmark, 200) : undefined;
    const userName = body.userName ? sanitizeText(body.userName, 100) : undefined;

    // Validate customer contact details for guest booking.
    if (body.guestBooking === true) {
      const validation = validateBookingForm({
        date: body.date,
        timeSlot: body.timeSlot,
        userName,
        userPhone: body.userPhone,
        address,
      });
      if (!validation.valid) {
        return NextResponse.json({ error: "Validation failed", details: validation.errors }, { status: 400 });
      }
    }

    const decoded = await verifyToken(req);
    const db = getAdminDb();
    if (!db) {
      return NextResponse.json(
        { error: "Booking service is not configured. Please contact support." },
        { status: 503 },
      );
    }
    const now = new Date().toISOString();
    const paymentStatus: BookingPaymentStatus = paymentMethod === "CASH" ? "PAY_LATER" : "PENDING";

    let booking: Omit<Booking, "id">;

    if (decoded) {
      booking = {
        businessId: body.businessId,
        businessName,
        userId: decoded.uid,
        userName: userName ?? decoded.name ?? "Customer",
        userPhone: body.userPhone ?? "",
        userEmail: body.userEmail,
        service,
        date: body.date,
        timeSlot: body.timeSlot,
        status: "pending",
        paymentMethod,
        paymentStatus,
        notes,
        address,
        landmark,
        guestBooking: false,
        estimatedAmount: amount,
        customerName: userName ?? decoded.name ?? "Customer",
        customerPhone: body.userPhone ?? "",
        serviceAddress: address,
        serviceLabel: service,
        scheduledAt: getScheduledAt(body.date, body.timeSlot),
        createdAt: now,
        updatedAt: now,
      };
    } else if (body.guestBooking === true) {
      if (!userName?.trim() || !body.userPhone?.trim()) {
        return NextResponse.json({ error: "Guest bookings require userName and userPhone" }, { status: 400 });
      }
      const phone = normalizePhone(body.userPhone);
      booking = {
        businessId: body.businessId,
        businessName,
        userId: `guest:${phone}`,
        userName: userName.trim(),
        userPhone: body.userPhone.trim(),
        userEmail: body.userEmail,
        service,
        date: body.date,
        timeSlot: body.timeSlot,
        status: "pending",
        paymentMethod,
        paymentStatus,
        notes,
        address,
        landmark,
        guestBooking: true,
        estimatedAmount: amount,
        customerName: userName.trim(),
        customerPhone: body.userPhone.trim(),
        serviceAddress: address,
        serviceLabel: service,
        scheduledAt: getScheduledAt(body.date, body.timeSlot),
        createdAt: now,
        updatedAt: now,
      };
    } else {
      return NextResponse.json({ error: "Unauthorized. Please log in or mark as guest booking." }, { status: 401 });
    }

    const bookingId = idempotencyKey;
    const bookingData = Object.fromEntries(
      Object.entries(booking).filter(([, value]) => value !== undefined),
    ) as Omit<Booking, "id">;
    const storedBooking = { id: bookingId, ...bookingData };
    const docRef = db.collection("bookings").doc(bookingId);
    const created = await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(docRef);
      if (existing.exists) {
        const existingBooking = existing.data() as Record<string, unknown>;
        if (!isSameBookingRequest(existingBooking, bookingData)) {
          throw new IdempotencyConflictError("Idempotency key was already used for a different booking.");
        }
        return false;
      }

      transaction.create(docRef, storedBooking);
      return true;
    });

    if (created) {
      void sendBookingConfirmation({
        toEmail: booking.userEmail,
        toPhone: booking.userPhone,
        customerName: booking.userName,
        businessName: booking.businessName,
        service: booking.service,
        date: booking.date,
        timeSlot: booking.timeSlot,
        bookingId,
      });
    }

    return NextResponse.json(
      {
        id: bookingId,
        status: booking.status,
        paymentMethod: booking.paymentMethod,
        paymentStatus: booking.paymentStatus,
      },
      { status: created ? 201 : 200 },
    );
  } catch (err) {
    if (err instanceof IdempotencyConflictError) {
      return NextResponse.json({ error: "This booking request was already used. Please start a new booking." }, { status: 409 });
    }
    console.error("[POST /api/bookings]", err);
    const errorCode = typeof err === "object" && err !== null && "code" in err
      ? String(err.code)
      : "";
    if (["4", "8", "14", "deadline-exceeded", "resource-exhausted", "unavailable"].includes(errorCode.toLowerCase())) {
      return NextResponse.json(
        { error: "Booking database is temporarily unavailable. Please try again shortly." },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: "Failed to create booking" }, { status: 500 });
  }
}
