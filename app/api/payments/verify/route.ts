// src/app/api/payments/verify/route.ts
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSession } from '@/lib/auth';
import { activatePaidOrder } from '@/lib/activateSubscription';

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      planType,
      shipping,
    } = await req.json();

    const secret = process.env.RAZORPAY_KEY_SECRET || '';
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return NextResponse.json(
        { error: 'Payment signature verification failed.' },
        { status: 400 }
      );
    }

    const result = await activatePaidOrder(razorpay_order_id, razorpay_payment_id);

    // Sync physical sticker delivery details to Google Sheet for PLUS_299 orders
    const webhookUrl = process.env.GOOGLE_SHEETS_ORDER_WEBHOOK_URL;
    if (webhookUrl && (planType === 'PLUS_299' || result.plan === 'PLUS_299') && shipping) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: razorpay_order_id,
            paymentId: razorpay_payment_id,
            
            plan: 'WHO PARK Plus + Sticker',
            amount: 299,
            vehiclePlate: shipping.plateNumber || '',
            receiverName: shipping.recipientName || '',
            mobileNumber: shipping.recipientPhone || '',
            pincode: shipping.pincode || '',
            address: shipping.addressLine || '',
            city: shipping.city || '',
            state: shipping.state || '',
          }),
        });
      } catch (sheetErr) {
        console.error('[GOOGLE SHEETS SYNC ERROR]', sheetErr);
      }
    }

    return NextResponse.json({
      success: true,
      plan: result.plan,
      planExpiresAt: result.planExpiresAt,
    });
  } catch (err: any) {
    console.error('[VERIFY PAYMENT ERROR]', err);
    return NextResponse.json(
      { error: err?.message || 'Could not verify payment.' },
      { status: 500 }
    );
  }
}