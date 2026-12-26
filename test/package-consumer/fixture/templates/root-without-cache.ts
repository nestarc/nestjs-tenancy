import 'reflect-metadata';
import {
  TenancyContext,
  TenancyService,
  TenancyTelemetryService,
  type TenancyModuleOptions,
} from '@nestarc/tenancy';
import {
  TestTenancyModule,
  withTenant,
  type TestTenancyModuleOptions,
} from '@nestarc/tenancy/testing';

const moduleOptions: TenancyModuleOptions = {
  tenantExtractor: 'x-tenant-id',
};
const testModuleOptions: TestTenancyModuleOptions = moduleOptions;

// Library consumers must be able to emit declarations for inferred return types.
export function openSpan(telemetry: TenancyTelemetryService) {
  return telemetry.startSpan('test');
}

export function getSpanContext(telemetry: TenancyTelemetryService) {
  return openSpan(telemetry)?.spanContext();
}

export function getTraceState(telemetry: TenancyTelemetryService) {
  return getSpanContext(telemetry)?.traceState;
}

async function main(): Promise<void> {
  if (
    typeof TenancyContext !== 'function' ||
    typeof TenancyService !== 'function' ||
    typeof TestTenancyModule !== 'function' ||
    typeof withTenant !== 'function'
  ) {
    throw new Error('Root/testing import requires an optional peer');
  }

  const telemetry = new TenancyTelemetryService({
    ...moduleOptions, telemetry: { createSpans: true },
  });
  await telemetry.onModuleInit();
  const result = telemetry.withSpan('work', { attempt: 1 }, (span) => {
    if (span !== null) throw new Error('Expected a null span without OpenTelemetry');
    return 'completed';
  });
  if (result !== 'completed') throw new Error('Telemetry skipped the application callback');

  const context = new TenancyContext();
  const service = new TenancyService(context);
  const observedTenant = await withTenant(
    'tenant-without-cache',
    () => service.getCurrentTenantOrThrow(),
    context,
  );
  if (observedTenant !== 'tenant-without-cache') {
    throw new Error(`Unexpected tenant context: ${observedTenant}`);
  }

  const testModule = TestTenancyModule.register(testModuleOptions);
  if (testModule.module !== TestTenancyModule) {
    throw new Error('Testing subpath returned an invalid dynamic module');
  }

  console.log('root/testing package smoke passed without optional peers');
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
