// Entry point: load .env (if present) before any module reads process.env.
try {
  process.loadEnvFile();
} catch {
  // no .env file: rely on the real environment
}

await import('./server.js');
