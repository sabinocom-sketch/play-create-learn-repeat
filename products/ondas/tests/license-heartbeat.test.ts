import {describe,expect,it} from 'vitest';
import {DEFAULT_LICENSE_TOLERANCE_MS,licenseValidationExpired} from '../src/licenseHeartbeat';

describe('license heartbeat tolerance',()=>{
  it('allows a transient outage before 120 seconds',()=>{
    expect(DEFAULT_LICENSE_TOLERANCE_MS).toBe(120_000);
    expect(licenseValidationExpired(1_000,120_999)).toBe(false);
  });

  it('blocks at the configured maximum without a positive validation',()=>{
    expect(licenseValidationExpired(1_000,121_000)).toBe(true);
    expect(licenseValidationExpired(1_000,31_000,30_000)).toBe(true);
  });

  it('recovers its deadline after a new positive validation',()=>{
    const recoveredAt=200_000;
    expect(licenseValidationExpired(recoveredAt,recoveredAt+119_999)).toBe(false);
  });
});
