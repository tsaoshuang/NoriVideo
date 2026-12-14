export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'edge'
    || process.env.NODE_ENV !== 'production'
    || process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return
  }

  const { assertProductionNextAuthHttps, registerProductionInstrumentation } = await import('./instrumentation-runtime')
  assertProductionNextAuthHttps()

  if (process.env.NORI_APP_SURFACE === 'admin' || process.env.SERVICE_MODE === 'web') {
    return
  }

  await registerProductionInstrumentation()
}
