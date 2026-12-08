function databaseTarget(value: string | undefined, name: string) {
  if (!value) throw new Error(`Set ${name} explicitly for the disposable benchmark database.`);

  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.hostname.includes('%')
      || !url.username || url.pathname.length <= 1 || url.port === '0' || url.hash
      || [...url.searchParams.keys()].some((key) => key !== 'sslmode')) {
      throw new Error();
    }
    const role = decodeURIComponent(url.username);
    // pg-connection-string decodes the database path with decodeURI.
    const database = decodeURI(url.pathname.slice(1));
    if ([role, database, decodeURIComponent(url.password)].some((field) => field.includes('\0'))) {
      throw new Error();
    }
    // pg otherwise takes an omitted port from PGPORT, which can change the reset target.
    if (!url.port) url.port = '5432';
    return { url, host: url.hostname.toLowerCase(), database, role };
  } catch {
    // URL parsing errors can include the full input, including credentials.
    throw new Error(`${name} requires a PostgreSQL URL with a user, TCP host and database. Only the sslmode query parameter is supported.`);
  }
}

export function benchmarkDatabaseUrls(env: NodeJS.ProcessEnv = process.env): { adminUrl: string; appUrl: string } {
  const admin = databaseTarget(env.DATABASE_URL, 'DATABASE_URL');
  const app = databaseTarget(env.APP_DATABASE_URL, 'APP_DATABASE_URL');
  if (admin.host !== app.host || admin.url.port !== app.url.port || admin.database !== app.database) {
    throw new Error('DATABASE_URL and APP_DATABASE_URL must select the same disposable PostgreSQL host, port and database.');
  }
  if (admin.role === app.role) {
    throw new Error('DATABASE_URL and APP_DATABASE_URL must select different admin and application roles.');
  }
  return { adminUrl: admin.url.href, appUrl: app.url.href };
}
