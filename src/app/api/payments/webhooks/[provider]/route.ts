import { NextRequest, NextResponse } from 'next/server'
import { ensureDistributionHooksRegistered } from '@/lib/distribution/bootstrap'
import { logError } from '@/lib/logging/core'
import { OutOfOrderRefundDeferredError, handlePaymentWebhook } from '@/lib/payments/service'

ensureDistributionHooksRegistered()

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params
  const rawBody = await request.text()

  try {
    const result = await handlePaymentWebhook({
      provider,
      rawBody,
      headers: request.headers,
    })

    if (!result.accepted) {
      return NextResponse.json(
        { code: 'FAIL', message: result.reason || 'Webhook verification failed' },
        { status: result.statusCode || 400 },
      )
    }

    if (provider === 'alipay') {
      return new NextResponse('success', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    if (provider === 'lakala') {
      return NextResponse.json({ code: 'SUCCESS', message: '执行成功' })
    }

    return NextResponse.json({ code: 'SUCCESS', message: 'OK', ...result })
  } catch (error) {
    if (error instanceof OutOfOrderRefundDeferredError) {
      logError('[PaymentWebhook] Deferred out-of-order refund for retry', {
        provider,
        reason: error.message,
      })
      // Trigger payment provider retry for out-of-order refund arrival before settlement.
      return NextResponse.json(
        { code: 'FAIL', message: 'Webhook retry requested' },
        { status: 500 },
      )
    }
    logError('[PaymentWebhook] Unexpected processing error', {
      provider,
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(
      { code: 'FAIL', message: 'Webhook processing failed' },
      { status: 500 },
    )
  }
}
