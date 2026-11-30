export const DEFAULT_LICENSE_TOLERANCE_MS=120_000;

export function licenseValidationExpired(lastPositive:number,now:number,tolerance=DEFAULT_LICENSE_TOLERANCE_MS):boolean{
  return now-lastPositive>=tolerance;
}
