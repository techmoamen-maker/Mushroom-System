// Production guard for QA/e2e scripts.
//
// Every QA script that targets the production Convex deployment or the production
// frontend (which talks to production Convex) must import this and call
// `assertNotProduction()` before making any network request.
//
// Refuses to run unless `--force-production` is passed on the command line.
// Checks:
//   1. The target base URL contains `dynamic-rabbit-776` (production Convex site)
//   2. NODE_ENV === 'production' or VERCEL_ENV === 'production'
//   3. CONVEX_DEPLOYMENT starts with 'prod:' or contains 'prod'
//
// QA scripts should run against the dev deployment (tame-lemming-550.convex.cloud
// locally) or against a local server. Only an operator who explicitly opts in
// with --force-production may run them against production.

const PRODUCTION_CONVEX_SITE = 'dynamic-rabbit-776';
const PRODUCTION_VERCEL_APP = 'mushroom-system-app-phi';

function isProductionEnv(): boolean {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
    return true;
  }
  const dep = process.env.CONVEX_DEPLOYMENT ?? '';
  return dep.startsWith('prod:') || /\bprod\b/i.test(dep);
}

function isProductionUrl(baseUrl: string): boolean {
  const u = baseUrl.toLowerCase();
  return u.includes(PRODUCTION_CONVEX_SITE) || u.includes(PRODUCTION_VERCEL_APP);
}

/**
 * Call this at the top of every QA/e2e script that touches production.
 * `baseUrl` is the site/API URL the script targets (e.g. the Convex site URL or Vercel app URL).
 * `extraUrls` are any additional URLs the script may call.
 */
export function assertNotProduction({
  baseUrl,
  extraUrls = [],
  allowList = [],
}: {
  baseUrl: string;
  extraUrls?: string[];
  allowList?: string[];
}): void {
  const force = process.argv.includes('--force-production');
  if (force) {
    return;
  }

  const urls = [baseUrl, ...extraUrls, ...allowList];
  for (const u of urls) {
    if (isProductionUrl(u)) {
      throw new Error(
        `Refusing to run QA against production URL "${u}". ` +
          'Re-run with --force-production if you explicitly intend to touch production. ' +
          'QA scripts must target the dev deployment or a local server.',
      );
    }
  }

  if (isProductionEnv()) {
    throw new Error(
      `Refusing to run QA in production environment (NODE_ENV=${process.env.NODE_ENV} ` +
        `CONVEX_DEPLOYMENT=${process.env.CONVEX_DEPLOYMENT ?? '(none)'}). ` +
        'Re-run with --force-production if you explicitly intend to touch production.',
    );
  }
}

export { isProductionEnv, isProductionUrl, PRODUCTION_CONVEX_SITE, PRODUCTION_VERCEL_APP };
